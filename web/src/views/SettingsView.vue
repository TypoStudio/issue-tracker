<template>
  <div class="settings-wrap">
    <div class="settings-cols">
      <div class="settings-col">
        <!-- project management -->
        <section class="card" :class="{ 'sec-collapsed': isSecCollapsed('projects') }">
          <div class="card-head sec-head">
            <h2 class="card-title sec-toggle" @click="toggleSec('projects')">
              <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('folder')"></svg>
              {{ t('views.settings.projectManagement') }}
              <span class="card-count">{{ visibleProjects.length }}</span>
            <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
            <div class="card-head-actions">
              <button v-if="authStore.isMaster || authStore.isLeader" type="button" class="btn btn-ghost card-head-add" data-test="project-import-open" @click.stop="projectImportOpen = true">{{ t('views.projectTransfer.importAction') }}</button>
              <button v-if="!hasSampleProject" type="button" class="btn btn-ghost card-head-add" :disabled="addSampleBusy" @click="addSampleProject">
                <span v-if="addSampleBusy" class="btn-spin"></span>
                {{ t('views.settings.addSampleProject') }}
              </button>
              <button type="button" class="btn btn-primary card-head-add" @click="openAddProject">
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('plus')"></svg>
                {{ t('views.settings.addProjectTitle') }}
              </button>
            </div>
          </div>
          <div class="item-list">
            <div
              v-for="(p, idx) in visibleProjects"
              :key="p.id"
              class="item-row project-row"
              :class="{ dragging: projDragIdx === idx, 'drag-over': projDropIdx === idx }"
              draggable="true"
              @dragstart="onProjDragStart(idx, $event)"
              @dragover.prevent="projDropIdx = idx"
              @dragleave="onProjDragLeave(idx)"
              @drop.prevent="onProjDrop(idx)"
              @dragend="onProjDragEnd"
            >
              <span class="drag-handle" :title="t('views.settings.dragToReorder')">
                <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
                  <circle cx="3" cy="2" r="1.2"/><circle cx="7" cy="2" r="1.2"/>
                  <circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/>
                  <circle cx="3" cy="12" r="1.2"/><circle cx="7" cy="12" r="1.2"/>
                </svg>
              </span>
              <svg v-if="p.confidential" class="project-crm-icon" :style="{ color: p.color }" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('lock')"></svg>
              <svg v-else-if="p.template === 'crm'" class="project-crm-icon" :style="{ color: p.color }" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('crm')"></svg>
              <span v-else class="project-dot" :style="{ background: p.color }"></span>
              <strong class="project-name">{{ p.name }}</strong>
              <code class="project-prefix">{{ p.prefix || '—' }}</code>
              <span class="team-badge" v-if="p.teamId">{{ issueStore.getTeamName(p.teamId) }}</span>
              <span class="team-badge muted" v-else>{{ t('views.settings.shared') }}</span>
              <span v-if="p.isPublicReadable" class="public-badge" :title="t('views.settings.publicBadgeTitle')">{{ t('views.settings.publicBadge') }}</span>
              <span v-if="p.confidential" class="confidential-badge">{{ t('views.settings.confidentialBadge') }}</span>
              <div class="row-bottom">
                <div class="row-actions">
                  <button class="btn-action icon-only" :title="t('common.edit')" :aria-label="t('common.edit')" @click="startEditProject(p)">
                    <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('edit')"></svg>
                  </button>
                  <button v-if="authStore.isMaster || authStore.isLeader" class="btn-action icon-only" :title="t('views.projectTransfer.exportAction')" :aria-label="t('views.projectTransfer.exportAction')" data-test="project-export-open" @click="projectExportTarget = p">
                    <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('download')"></svg>
                  </button>
                  <button class="btn-action danger icon-only" :title="t('views.settings.archiveProject')" :aria-label="t('views.settings.archiveProject')" :disabled="projectDeletingId === p.id" @click="archiveProjectItem(p.id)">
                    <span v-if="projectDeletingId === p.id" class="btn-spin"></span>
                    <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('archive')"></svg>
                  </button>
                </div>
              </div>
            </div>
            <p v-if="visibleProjects.length === 0" class="no-projects">{{ t('views.settings.noProjects') }}</p>
          </div>

          <!-- Archived projects (separate section) -->
          <div v-if="archivedProjects.length" class="archived-section">
            <h3 class="archived-title">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('archive')"></svg>
              {{ t('views.settings.archivedProjects') }} <span class="card-count">{{ archivedProjects.length }}</span>
            </h3>
            <div class="item-list">
              <div v-for="p in archivedProjects" :key="p.id" class="item-row project-row is-archived">
                <span class="project-dot" :style="{ background: p.color }"></span>
                <strong class="project-name">{{ p.name }}</strong>
                <code class="project-prefix">{{ p.prefix || '—' }}</code>
                <div class="row-actions">
                  <button class="btn-action" :disabled="restoringId === p.id" @click="restoreProjectItem(p.id)">
                    <span v-if="restoringId === p.id" class="btn-spin"></span>
                    {{ t('views.settings.restore') }}
                  </button>
                  <button class="btn-action danger" @click="openPurge(p)">{{ t('views.settings.purgeProject') }}</button>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- status management (regular statuses only; CRM statuses moved to CRM taxonomy settings) -->
        <StatusManager mode="default" :title="t('views.settings.statusManagement')" />

        <!-- issue type management -->
        <section class="card" :class="{ 'sec-collapsed': isSecCollapsed('types') }">
          <div class="card-head sec-head">
            <h2 class="card-title sec-toggle" @click="toggleSec('types')">
              <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('layers')"></svg>
              {{ t('views.settings.typeManagement') }}
              <span class="card-count">{{ issueStore.typeOptions.length }}</span>
            <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
            <button v-if="authStore.isMaster && issueStore.typeOptions.length === 0" type="button" class="btn-seed-default" :disabled="seedingType" @click="seedTypes">
              <span v-if="seedingType" class="btn-spin"></span>{{ t('views.settings.addDefaults') }}
            </button>
          </div>
          <div class="item-list">
            <template v-if="issueStore.loading && issueStore.typeOptions.length === 0">
              <div v-for="i in 3" :key="`sk-ty-${i}`" class="item-row status-row" style="display:flex; align-items:center; gap:10px; padding:8px 12px;">
                <Skeleton width="14" height="14" shape="circle" />
                <Skeleton width="120" height="14" />
                <Skeleton width="60" height="12" style="margin-left:auto;" />
              </div>
            </template>
            <div v-if="!issueStore.loading && issueStore.typeOptions.length === 0" class="ui-empty">{{ t('views.settings.noTypes') }}</div>
            <div
              v-for="(ty, idx) in issueStore.typeOptions"
              :key="ty + '-' + renderKey"
              class="item-row status-row"
              :class="{ dragging: typeDragIdx === idx, 'drag-over': typeDropIdx === idx }"
              :draggable="authStore.isMaster"
              @dragstart="authStore.isMaster && onTypeDragStart(idx, $event)"
              @dragover.prevent="authStore.isMaster && (typeDropIdx = idx)"
              @dragleave="authStore.isMaster && onTypeDragLeave(idx)"
              @drop.prevent="authStore.isMaster && onTypeDrop(idx)"
              @dragend="authStore.isMaster && onTypeDragEnd()"
            >
              <template v-if="authStore.isMaster && editingType === ty">
                <input v-model="editTypeColor" type="color" class="field-color" />
                <input v-model="editTypeLabel" class="field field-sm" :placeholder="t('views.settings.displayNamePlaceholder')" />
                <input v-model="editTypeKey" class="field field-sm" :placeholder="t('views.settings.englishKeyPlaceholder')" style="max-width:210px" />
                <button class="btn-action save" :disabled="typeSavingKey === ty" @click="saveType(ty)">
                  <span v-if="typeSavingKey === ty" class="btn-spin"></span>
                  <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('save')"></svg>
                  {{ t('common.save') }}
                </button>
                <button class="btn-action" @click="editingType = null">{{ t('common.cancel') }}</button>
              </template>
              <template v-else>
                <span v-if="authStore.isMaster" class="drag-handle" :title="t('views.settings.dragToReorder')">
                  <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
                    <circle cx="3" cy="2" r="1.2"/><circle cx="7" cy="2" r="1.2"/>
                    <circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/>
                    <circle cx="3" cy="12" r="1.2"/><circle cx="7" cy="12" r="1.2"/>
                  </svg>
                </span>
                <span class="status-dot" :style="{ background: typeHexMap[ty] || '#6a748a' }"></span>
                <span class="status-label">{{ typeLabelMap[ty] || ty }}</span>
                <svg class="type-key-icon" :style="{ color: typeHexMap[ty] || '#6a748a' }" viewBox="0 0 24 24" v-html="typeIcon(ty)"></svg>
                <code class="status-code">{{ ty }}</code>
                <div v-if="authStore.isMaster" class="row-actions">
                  <button class="btn-action icon-only" :title="t('common.edit')" :aria-label="t('common.edit')" @click="startEditType(ty)">
                    <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('edit')"></svg>
                  </button>
                  <button class="btn-action danger icon-only" :title="t('common.delete')" :aria-label="t('common.delete')" :disabled="typeDeletingKey === ty" @click="deleteType(ty)">
                    <span v-if="typeDeletingKey === ty" class="btn-spin"></span>
                    <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('trash')"></svg>
                  </button>
                </div>
              </template>
            </div>
          </div>
          <form v-if="authStore.isMaster" class="add-form" @submit.prevent="addType">
            <input v-model="newTypeColor" type="color" class="field-color" @input="newTypeColorTouched = true" />
            <input v-model="newTypeLabel" :placeholder="t('views.settings.displayNamePlaceholder')" required class="field" @input="onNewTypeLabelInput" />
            <input v-model="newTypeKey" :placeholder="t('views.settings.snakeCasePlaceholder')" required class="field" style="max-width:210px" />
            <button type="submit" class="btn btn-primary" :disabled="addTypeBusy">
              <span v-if="addTypeBusy" class="btn-spin"></span>{{ t('common.add') }}
            </button>
          </form>
        </section>
      </div>

      <div class="settings-col">
        <!-- tag management -->
        <section class="card" :class="{ 'sec-collapsed': isSecCollapsed('tags') }">
          <h2 class="card-title sec-head sec-toggle" @click="toggleSec('tags')">
            <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('tag')"></svg>
            {{ t('views.settings.tagManagement') }} <span class="card-count">{{ tagsWithCount.length }}</span>
          <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
          <p class="card-desc">{{ t('views.settings.tagDescription') }}</p>
          <div class="tag-pill-wrap">
            <span v-for="tag in tagsWithCount" :key="tag.name" class="tag-pill">
              <button type="button" class="tag-pill-name" :title="t('views.settings.viewInIssues', { name: tag.name })" @click="gotoTagIssues(tag.name)">{{ tag.name }}</button>
              <span class="tag-pill-count">{{ tag.count }}</span>
              <button class="tag-pill-del" :title="t('views.settings.deleteTagTitle', { name: tag.name })" :disabled="tagDeletingName === tag.name" @click="deleteTagItem(tag.name)">
                <span v-if="tagDeletingName === tag.name" class="btn-spin"></span><template v-else>×</template>
              </button>
            </span>
            <span v-if="tagsWithCount.length === 0" class="no-tags">{{ t('views.settings.noTags') }}</span>
          </div>
        </section>

        <!-- resolution management (해결상태) — how an issue ended, a separate axis from status.
             With none configured the required-on-done rule is off, on the server as well. -->
        <section class="card" :class="{ 'sec-collapsed': isSecCollapsed('resolutions') }">
          <div class="card-head sec-head">
            <h2 class="card-title sec-toggle" @click="toggleSec('resolutions')">
              <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('check')"></svg>
              {{ t('views.settings.resolutionManagement') }}
              <span class="card-count">{{ issueStore.resolutionOptions.length }}</span>
            <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
            <button v-if="authStore.isMaster && issueStore.resolutionOptions.length === 0" type="button" class="btn-seed-default" :disabled="seedingResolution" @click="seedResolutions">
              <span v-if="seedingResolution" class="btn-spin"></span>{{ t('views.settings.addDefaults') }}
            </button>
          </div>
          <div class="item-list">
            <div v-if="!issueStore.resolutionOptions.length" class="ui-empty">{{ t('views.settings.noResolutions') }}</div>
            <div
              v-for="(rs, idx) in issueStore.resolutionOptions"
              :key="rs + '-' + renderKey"
              class="item-row status-row"
              :class="{ dragging: resDragIdx === idx, 'drag-over': resDropIdx === idx }"
              :draggable="authStore.isMaster"
              @dragstart="authStore.isMaster && onResDragStart(idx, $event)"
              @dragover.prevent="authStore.isMaster && (resDropIdx = idx)"
              @dragleave="authStore.isMaster && onResDragLeave(idx)"
              @drop.prevent="authStore.isMaster && onResDrop(idx)"
              @dragend="authStore.isMaster && onResDragEnd()"
            >
              <template v-if="authStore.isMaster && editingRes === rs">
                <input v-model="editResColor" type="color" class="field-color" />
                <input v-model="editResLabel" class="field field-sm" :placeholder="t('views.settings.displayNamePlaceholder')" />
                <input v-model="editResKey" class="field field-sm" :placeholder="t('views.settings.englishKeyPlaceholder')" style="max-width:210px" />
                <button class="btn-action save" :disabled="resSavingKey === rs" @click="saveRes(rs)">
                  <span v-if="resSavingKey === rs" class="btn-spin"></span>
                  <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('save')"></svg>
                  {{ t('common.save') }}
                </button>
                <button class="btn-action" @click="editingRes = null">{{ t('common.cancel') }}</button>
              </template>
              <template v-else>
                <span v-if="authStore.isMaster" class="drag-handle" :title="t('views.settings.dragToReorder')">
                  <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
                    <circle cx="3" cy="2" r="1.2"/><circle cx="7" cy="2" r="1.2"/>
                    <circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/>
                    <circle cx="3" cy="12" r="1.2"/><circle cx="7" cy="12" r="1.2"/>
                  </svg>
                </span>
                <span class="status-dot" :style="{ background: resolutionHexMap[rs] || '#6a748a' }"></span>
                <span class="status-label">{{ resolutionLabelMap[rs] || rs }}</span>
                <code class="status-code">{{ rs }}</code>
                <div v-if="authStore.isMaster" class="row-actions">
                  <button class="btn-action icon-only" :title="t('common.edit')" :aria-label="t('common.edit')" @click="startEditRes(rs)">
                    <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('edit')"></svg>
                  </button>
                  <button class="btn-action danger icon-only" :title="t('common.delete')" :aria-label="t('common.delete')" :disabled="resDeletingKey === rs" @click="deleteRes(rs)">
                    <span v-if="resDeletingKey === rs" class="btn-spin"></span>
                    <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('trash')"></svg>
                  </button>
                </div>
              </template>
            </div>
          </div>
          <form v-if="authStore.isMaster" class="add-form" @submit.prevent="addRes">
            <input v-model="newResColor" type="color" class="field-color" @input="newResColorTouched = true" />
            <input v-model="newResLabel" :placeholder="t('views.settings.displayNamePlaceholder')" required class="field" @input="onNewResLabelInput" />
            <input v-model="newResKey" :placeholder="t('views.settings.snakeCasePlaceholder')" required class="field" style="max-width:210px" />
            <button type="submit" class="btn btn-primary" :disabled="addResBusy">
              <span v-if="addResBusy" class="btn-spin"></span>{{ t('common.add') }}
            </button>
          </form>
        </section>
      </div>
    </div>

    <!-- project add/edit modal (shared) -->
    <div v-if="showAddProject || editingProject" class="modal-overlay" :style="{ zIndex: projectZ }" @click.self="requestCloseProject()">
      <form class="modal" @submit.prevent="onSubmitProject">
        <header class="modal-head" v-drag-handle>
          <h3 class="modal-title">{{ isEditProject ? t('views.settings.editProjectTitle') : t('views.settings.addProjectTitle') }}</h3>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="requestCloseProject()">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
          </button>
        </header>
        <div class="modal-body">
          <div class="field-row">
            <label class="field-label">{{ t('views.settings.projectPrefix') }}</label>
            <div class="name-color">
              <input v-model="projectForm.color" type="color" class="field-color" :title="t('views.settings.projectColor')" @input="colorTouched = true" />
              <input v-model="projectForm.prefix" required class="field" :placeholder="t('views.settings.prefixPlaceholder')" />
            </div>
          </div>
          <div class="field-row">
            <label class="field-label">{{ t('views.settings.projectName') }}</label>
            <input v-model="projectForm.name" required class="field" :placeholder="t(isEditProject ? 'views.settings.namePlaceholder' : 'views.settings.projectNamePlaceholder')" />
          </div>
          <div class="field-row">
            <label class="field-label">{{ t('views.settings.projectTeam') }}</label>
            <ComboSelect v-model="projectForm.teamId" class="combo-full" :disabled="authStore.isLeader" :options="teamOptions" />
          </div>
          <div class="field-row">
            <label class="field-label">{{ t('views.settings.projectTemplate') }}</label>
            <ComboSelect v-model="projectTemplate" class="combo-full" :options="projectTemplateOptions" />
            <small v-if="isEditProject" class="field-hint">{{ t('views.settings.projectTemplateEditWarn') }}</small>
          </div>
          <div class="field-row">
            <label class="field-label">{{ t('views.settings.maxFileSize') }}</label>
            <input v-model.number="projectForm.maxFileSizeMb" type="number" :min="1" :max="uploadMaxMb" step="1" class="field" />
            <small class="field-hint">{{ t('views.settings.maxFileSizeHint', { max: uploadMaxMb }) }}</small>
          </div>
          <div v-if="!isStandalone" class="field-row">
            <label class="field-label">{{ t('views.settings.publicLabel') }}</label>
            <label class="public-toggle">
              <input v-model="projectForm.isPublicReadable" type="checkbox" />
              <span>{{ t('views.settings.publicToggle') }}</span>
            </label>
            <small class="field-hint public-warn" v-html="t('views.settings.publicWarn')"></small>
            <div v-if="projectForm.isPublicReadable && projectForm.prefix" class="public-link-row">
              <code class="public-link">{{ publicUrl(projectForm.prefix) }}</code>
              <button type="button" class="btn btn-outline btn-sm public-link-copy" @click="copyPublicUrl">
                {{ publicCopyDone ? t('views.settings.publicCopied') : t('views.settings.publicCopy') }}
              </button>
            </div>
          </div>
          <div class="field-row">
            <label class="field-label">{{ t('views.settings.confidentialLabel') }}</label>
            <label class="public-toggle">
              <input v-model="projectForm.confidential" type="checkbox" />
              <span>{{ t('views.settings.confidentialToggle') }}</span>
            </label>
            <small class="field-hint">{{ t('views.settings.confidentialHint') }}</small>
          </div>
          <div v-if="isEditProject && editingProjectMeta?.createdByName" class="field-row">
            <label class="field-label">{{ t('views.settings.createdBy') }}</label>
            <span class="field-static">{{ editingProjectMeta.createdByName }}<span v-if="editingProjectMeta.createdAt" class="field-static-date"> · {{ formatShortDate(editingProjectMeta.createdAt) }}</span></span>
          </div>
        </div>
        <footer class="modal-foot">
          <button type="button" class="btn btn-text" @click="requestCloseProject()">{{ t('common.cancel') }}</button>
          <button type="submit" class="btn btn-primary" :disabled="isEditProject ? !!projectSavingId : addProjectBusy">
            <span v-if="isEditProject ? projectSavingId : addProjectBusy" class="btn-spin"></span>{{ isEditProject ? t('common.save') : t('common.create') }}
          </button>
        </footer>
      </form>
    </div>

    <!-- Project hard-delete modal (count preview + name confirmation + progress) -->
    <ProjectExportModal v-if="projectExportTarget" :project="projectExportTarget" @close="projectExportTarget = null" />
    <ProjectImportModal v-if="projectImportOpen" @close="projectImportOpen = false" @imported="onProjectImported" />
    <PurgeConfirmModal
      v-if="purgeTarget"
      :title="t('views.settings.purgeTitle', { name: purgeTarget.name })"
      :message="t('views.settings.purgeWarn')"
      :require-match="purgeTarget.name"
      :confirm-label="t('views.settings.purgeProject')"
      :labels="purgeLabels"
      :load-preview="loadPurgePreview"
      :run-purge="runPurge"
      @close="purgeTarget = null"
      @done="onPurgeDone"
    />
  </div>
</template>

<script setup lang="ts">
import { isStandalone } from '@/utils/standalone'
import { ref, computed, onMounted, watch } from 'vue'
import { useToggleModalDismiss } from '@/composables/useModalDismiss'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useIssueStore } from '@/stores/issueStore'
import Skeleton from '@/components/Skeleton.vue'
import ComboSelect from '@/components/ComboSelect.vue'
import StatusManager from '@/components/StatusManager.vue'
import PurgeConfirmModal from '@/components/PurgeConfirmModal.vue'
import ProjectExportModal from '@/components/ProjectExportModal.vue'
import ProjectImportModal from '@/components/ProjectImportModal.vue'
import { useAuthStore } from '@/stores/authStore'
import { useOrgStore } from '@/stores/orgStore'
import { get, del } from '@/api/client'
import type { Project } from '@/types/issue'
import { typeLabelMap, typeHexMap, typeIcon, resolutionLabelMap, resolutionHexMap, formatShortDate } from '@/utils/issue'
import { actionIcon, navIcon } from '@/utils/uiIcons'
import { colorFromSeed } from '@/utils/avatarColor'
import { themePrimaryHex } from '@/utils/themeColor'
import { useDialog } from '@/stores/dialogStore'
import { useCollapsibleSections } from '@/composables/useCollapsibleSections'

// Sections fold away so a long settings page stays scannable (styles: main.scss).
const { isSecCollapsed, toggleSec } = useCollapsibleSections('settings-collapsed')

const { t } = useI18n()
const dialog = useDialog()
const issueStore = useIssueStore()
const authStore = useAuthStore()
const orgStore = useOrgStore()

// Upload limits — 3MB by default, with a system ceiling (env MAX_UPLOAD_MB, 50MB by default).
// Fetched from the server at boot.
const uploadDefaultMb = ref(3)
const uploadMaxMb = ref(50)
onMounted(async () => {
  try {
    const data = await get<{ defaultMb: number; maxMb: number }>('/manage/config/upload-limit')
    if (data?.defaultMb) uploadDefaultMb.value = data.defaultMb
    if (data?.maxMb) uploadMaxMb.value = data.maxMb
  } catch { /* keep the defaults */ }
})

// ComboSelect options — teams (with a color dot).
const teamComboBase = computed(() => issueStore.teams.map(tm => ({ value: tm.id, label: tm.name, dot: tm.color })))
const teamOptions = computed(() => [{ value: '', label: t('views.settings.teamNone') }, ...teamComboBase.value])
const projectTemplateOptions = computed(() => [
  { value: 'default', label: t('views.settings.projectTemplateDefault') },
  { value: 'crm', label: t('views.settings.projectTemplateCrm') },
])
// Isolates the cast between ComboSelect's string and projectForm.template ('default'|'crm').
const projectTemplate = computed<string>({
  get: () => projectForm.value.template,
  set: (v) => { projectForm.value.template = v === 'crm' ? 'crm' : 'default' },
})

// ── tag management ──
const tagsWithCount = ref<{ name: string; count: number }[]>([])

const loadTagsWithCount = async () => {
  tagsWithCount.value = await get<{ name: string; count: number }[]>('/manage/tags/summary')
}

const router = useRouter()
const gotoTagIssues = (name: string) => {
  router.push({ path: '/issues', query: { tag: name } })
}

const deleteTagItem = async (name: string) => {
  if (tagDeletingName.value) return
  if (!(await dialog.confirm({ message: t('views.settings.deleteTagConfirm', { name }), danger: true }))) return
  tagDeletingName.value = name
  try {
    await del(`/manage/tags/${encodeURIComponent(name)}`)
    issueStore.issueMutationCount++
    await loadTagsWithCount()
  } finally { tagDeletingName.value = null }
}

onMounted(loadTagsWithCount)
const myTeamId = computed(() => issueStore.assignees.find(a => a.id === authStore.currentUser?.userId)?.teamId || '')
const visibleProjects = computed(() => {
  if (authStore.isLeader && myTeamId.value) return issueStore.projects.filter(p => p.teamId === myTeamId.value || !p.teamId)
  return issueStore.projects
})
const renderKey = ref(0)
const forceUpdate = () => { renderKey.value++ }

// ── project ──
const newProject = ref({ name: '', prefix: '', color: themePrimaryHex(), teamId: authStore.isLeader ? myTeamId.value : '', webhookUrl: '', maxFileSizeMb: uploadDefaultMb.value, isPublicReadable: false, confidential: false, template: 'default' as 'default' | 'crm' })
const editingProject = ref<string | null>(null)
const editProjectData = ref({ name: '', prefix: '', color: '', teamId: '', webhookUrl: '', maxFileSizeMb: 0, isPublicReadable: false, confidential: false, template: 'default' as 'default' | 'crm' })
const addProjectBusy = ref(false)
const addSampleBusy = ref(false)
// Hide the add button once the "시작하기" (GUIDE) sample project already exists.
const hasSampleProject = computed(() => issueStore.projects.some(p => p.prefix === 'GUIDE' || p.name === '시작하기'))
const showAddProject = ref(false)
const openAddProject = () => {
  newProject.value = { name: '', prefix: '', color: themePrimaryHex(), teamId: authStore.isLeader ? myTeamId.value : '', webhookUrl: '', maxFileSizeMb: uploadDefaultMb.value, isPublicReadable: false, confidential: false, template: 'default' }
  colorTouched.value = false
  showAddProject.value = true
}
// The color is derived deterministically from the prefix, the way profile avatars work. Once the
// user picks a color themselves (@input), it's never overwritten again. When editing, a saved color
// that isn't the prefix's derived one counts as user-picked.
const colorTouched = ref(false)
// One modal serves both add and edit: the form data and handlers branch on the mode.
const isEditProject = computed(() => !!editingProject.value)
const projectForm = computed(() => (editingProject.value ? editProjectData.value : newProject.value))
// Audit metadata for the project being edited (creator, …) — for display only.
const editingProjectMeta = computed(() => issueStore.projects.find(p => p.id === editingProject.value) || null)
const closeProjectModal = () => { showAddProject.value = false; editingProject.value = null }

// ESC/overlay/cancel — registers in modalStack and confirms when there are changes.
const projectModalOpen = computed(() => showAddProject.value || !!editingProject.value)
const projectSnapshot = ref('')
watch(projectModalOpen, (open) => { if (open) projectSnapshot.value = JSON.stringify(projectForm.value) })
const { requestClose: requestCloseProject, zIndex: projectZ } = useToggleModalDismiss(projectModalOpen, {
  onClose: closeProjectModal,
  isDirty: () => projectModalOpen.value && JSON.stringify(projectForm.value) !== projectSnapshot.value,
})
const onSubmitProject = () => { if (editingProject.value) saveProject(editingProject.value); else addProject() }
// Public address — the short share URL /<slug>/<PREFIX>. The project-shortcut route normalizes it to
// that project's issues, and signed-out visitors enter through the org's public path
// (loadPublicOrgMeta), seeing only that project's public issues.
const publicUrl = (prefix: string) => {
  const slug = orgStore.activeSlug
  const base = slug ? `/${slug}/` : '/'
  return `${window.location.origin}${base}${String(prefix || '').toUpperCase()}`
}
const publicCopyDone = ref(false)
const copyPublicUrl = async () => {
  if (!projectForm.value.prefix) return
  try {
    await navigator.clipboard.writeText(publicUrl(projectForm.value.prefix))
    publicCopyDone.value = true
    setTimeout(() => { publicCopyDone.value = false }, 1500)
  } catch { /* ignore clipboard permission denial */ }
}
// Watching the model (not @input) also catches IME input, where @input fires before v-model updates.
watch(() => projectForm.value.prefix, (prefix) => {
  if (!projectModalOpen.value || colorTouched.value) return
  projectForm.value.color = prefix ? colorFromSeed(prefix.toUpperCase()) : themePrimaryHex()
})
const projectSavingId = ref<string | null>(null)
const projectDeletingId = ref<string | null>(null)
const tagDeletingName = ref<string | null>(null)
const addProject = async () => {
  if (!newProject.value.name || addProjectBusy.value) return
  addProjectBusy.value = true
  try {
    await issueStore.addProject({ id: `proj-${Date.now()}`, name: newProject.value.name, prefix: newProject.value.prefix.toUpperCase(), color: newProject.value.color, teamId: newProject.value.teamId, webhookUrl: newProject.value.webhookUrl, maxFileSizeMb: newProject.value.maxFileSizeMb, isPublicReadable: newProject.value.isPublicReadable, confidential: newProject.value.confidential, template: newProject.value.template })
    newProject.value = { name: '', prefix: '', color: themePrimaryHex(), teamId: authStore.isLeader ? myTeamId.value : '', webhookUrl: '', maxFileSizeMb: uploadDefaultMb.value, isPublicReadable: false, confidential: false, template: 'default' }
    showAddProject.value = false
  } catch (err: any) {
    await dialog.alert({ message: err?.message || t('views.settings.projectCreateFailed') })
  } finally { addProjectBusy.value = false }
}
const addSampleProject = async () => {
  if (addSampleBusy.value) return
  if (!(await dialog.confirm({ message: t('views.settings.addSampleProjectConfirm') }))) return
  addSampleBusy.value = true
  try {
    await issueStore.addSampleProject()
  } catch (err: any) {
    await dialog.alert({ message: err?.message || t('views.settings.addSampleProjectFailed') })
  } finally { addSampleBusy.value = false }
}
const startEditProject = (p: Project) => { colorTouched.value = (p.color || '').toLowerCase() !== colorFromSeed((p.prefix || '').toUpperCase()); editingProject.value = p.id; editProjectData.value = { name: p.name, prefix: p.prefix || '', color: p.color, teamId: authStore.isLeader ? myTeamId.value : (p.teamId || ''), webhookUrl: p.webhookUrl || '', maxFileSizeMb: p.maxFileSizeMb || uploadDefaultMb.value, isPublicReadable: p.isPublicReadable === true, confidential: p.confidential === true, template: p.template || 'default' } }
const saveProject = async (id: string) => {
  if (projectSavingId.value) return
  // Don't send orgIds — the server derives them from teamId (or the active org).
  const payload: Partial<Project> = { ...editProjectData.value }
  projectSavingId.value = id
  try {
    await issueStore.updateProject(id, payload)
    editingProject.value = null
  } catch (err: any) {
    await dialog.alert({ message: err?.message || t('views.settings.projectSaveFailed') })
  } finally { projectSavingId.value = null }
}
// "Delete" means archive (soft, reversible). It leaves the main list and moves to the archived
// section below.
const archiveProjectItem = async (id: string) => {
  if (projectDeletingId.value) return
  if (!(await dialog.confirm({ message: t('views.settings.archiveConfirm'), danger: true }))) return
  projectDeletingId.value = id
  try { await issueStore.removeProject(id); await loadArchivedProjects() }
  finally { projectDeletingId.value = null }
}

// ── Archived projects (separate section) ──
const archivedProjects = ref<Project[]>([])
const restoringId = ref<string | null>(null)
const loadArchivedProjects = async () => {
  if (!authStore.isMaster) { archivedProjects.value = []; return }
  try { archivedProjects.value = (await issueStore.getArchivedProjects()) as Project[] }
  catch { archivedProjects.value = [] }
}
const restoreProjectItem = async (id: string) => {
  if (restoringId.value) return
  restoringId.value = id
  try { await issueStore.restoreProject(id); await loadArchivedProjects() }
  catch (err: any) { await dialog.alert({ message: err?.message || t('views.settings.restoreFailed') }) }
  finally { restoringId.value = null }
}
onMounted(loadArchivedProjects)

// ── Hard-delete (purge) modal ──
const purgeTarget = ref<Project | null>(null)
const projectExportTarget = ref<{ id: string; name: string; prefix: string; template?: string } | null>(null)
const projectImportOpen = ref(false)
const onProjectImported = async () => {
  projectImportOpen.value = false
  await issueStore.refreshMeta()
}
const purgeLabels = computed<Record<string, string>>(() => ({
  issues: t('purge.label.issues'),
  links: t('purge.label.links'),
  suggestions: t('purge.label.suggestions'),
  webhooks: t('purge.label.webhooks'),
  releases: t('purge.label.releases'),
  activity: t('purge.label.activity'),
  mentions: t('purge.label.mentions'),
  attachments: t('purge.label.attachments'),
}))
const openPurge = (p: Project) => { purgeTarget.value = p }
const loadPurgePreview = () => issueStore.getProjectPurgePreview(purgeTarget.value!.id)
const runPurge = (onProgress: (d: number, t: number) => void) =>
  issueStore.purgeProject(purgeTarget.value!.id, onProgress)
const onPurgeDone = async () => { await loadArchivedProjects() }
const truncateUrl = (url: string) => {
  try { return new URL(url).hostname } catch { return url.length > 30 ? url.slice(0, 30) + '...' : url }
}

// ── project drag and drop ──
const projDragIdx = ref<number | null>(null)
const projDropIdx = ref<number | null>(null)
const onProjDragStart = (idx: number, e: DragEvent) => {
  projDragIdx.value = idx
  if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(idx)) }
}
const onProjDrop = async (toIdx: number) => {
  const fromIdx = projDragIdx.value
  if (fromIdx === null || fromIdx === toIdx) { projDragIdx.value = null; projDropIdx.value = null; return }
  const arr = [...issueStore.projects]
  const [moved] = arr.splice(fromIdx, 1)
  arr.splice(toIdx, 0, moved!)
  issueStore.projects = arr
  projDragIdx.value = null
  projDropIdx.value = null
  await issueStore.saveProjectOrder(arr.map((p, i) => ({ id: p.id, order: i })))
}
const onProjDragLeave = (idx: number) => { if (projDropIdx.value === idx) projDropIdx.value = null }
const onProjDragEnd = () => { projDragIdx.value = null; projDropIdx.value = null }

// ── Issue type "add defaults" — bulk-creates the default options when no types exist.
const seedingType = ref(false)
const seedTypes = async () => {
  if (seedingType.value) return
  seedingType.value = true
  try { await issueStore.addDefaultTypes() } finally { seedingType.value = false }
}
// ── issue type ──
const newTypeKey = ref('')
const newTypeLabel = ref('')
const newTypeColor = ref(themePrimaryHex())
const newTypeColorTouched = ref(false)
const onNewTypeLabelInput = () => {
  if (newTypeColorTouched.value) return
  newTypeColor.value = newTypeLabel.value ? colorFromSeed(newTypeLabel.value) : themePrimaryHex()
}
const editingType = ref<string | null>(null)
const editTypeKey = ref('')
const editTypeLabel = ref('')
const editTypeColor = ref('')
const addTypeBusy = ref(false)
const typeSavingKey = ref<string | null>(null)
const typeDeletingKey = ref<string | null>(null)

const addType = async () => {
  if (!newTypeKey.value || !newTypeLabel.value || addTypeBusy.value) return
  addTypeBusy.value = true
  try {
    await issueStore.addType(newTypeKey.value, newTypeLabel.value, newTypeColor.value)
    newTypeKey.value = ''; newTypeLabel.value = ''; newTypeColor.value = themePrimaryHex(); newTypeColorTouched.value = false
    forceUpdate()
  } finally { addTypeBusy.value = false }
}
const startEditType = (key: string) => {
  editingType.value = key
  editTypeKey.value = key
  editTypeLabel.value = typeLabelMap[key] || key
  editTypeColor.value = typeHexMap[key] || '#6a748a'
}
const saveType = async (oldKey: string) => {
  const newKey = editTypeKey.value.trim()
  const label = editTypeLabel.value.trim()
  if (!newKey || !label || typeSavingKey.value) return
  typeSavingKey.value = oldKey
  try {
    if (newKey !== oldKey) {
      await issueStore.addType(newKey, label, editTypeColor.value)
      await issueStore.removeType(oldKey)
    } else {
      await issueStore.addType(oldKey, label, editTypeColor.value)
    }
    editingType.value = null; forceUpdate()
  } finally { typeSavingKey.value = null }
}
const deleteType = async (key: string) => {
  if (typeDeletingKey.value) return
  if (!(await dialog.confirm({ message: t('views.settings.deleteConfirm'), danger: true }))) return
  typeDeletingKey.value = key
  try { await issueStore.removeType(key); forceUpdate() }
  finally { typeDeletingKey.value = null }
}

// issue type drag and drop
const typeDragIdx = ref<number | null>(null)
const typeDropIdx = ref<number | null>(null)
const onTypeDragStart = (idx: number, e: DragEvent) => {
  typeDragIdx.value = idx
  if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(idx)) }
}
const onTypeDragLeave = (idx: number) => { if (typeDropIdx.value === idx) typeDropIdx.value = null }
const onTypeDrop = async (toIdx: number) => {
  const fromIdx = typeDragIdx.value
  if (fromIdx === null || fromIdx === toIdx) { typeDragIdx.value = null; typeDropIdx.value = null; return }
  const arr = [...issueStore.typeOptions]
  const [moved] = arr.splice(fromIdx, 1)
  arr.splice(toIdx, 0, moved!)
  issueStore.typeOptions = arr
  typeDragIdx.value = null
  typeDropIdx.value = null
  forceUpdate()
  await issueStore.saveTypeOrder(arr.map((key, i) => ({ key, order: i })))
}
const onTypeDragEnd = () => { typeDragIdx.value = null; typeDropIdx.value = null }

// ── resolution (해결상태) ──
const seedingResolution = ref(false)
const seedResolutions = async () => {
  if (seedingResolution.value) return
  seedingResolution.value = true
  try { await issueStore.addDefaultResolutions() } finally { seedingResolution.value = false }
}
const newResKey = ref('')
const newResLabel = ref('')
const newResColor = ref(themePrimaryHex())
const newResColorTouched = ref(false)
const onNewResLabelInput = () => {
  if (newResColorTouched.value) return
  newResColor.value = newResLabel.value ? colorFromSeed(newResLabel.value) : themePrimaryHex()
}
const editingRes = ref<string | null>(null)
const editResKey = ref('')
const editResLabel = ref('')
const editResColor = ref('')
const addResBusy = ref(false)
const resSavingKey = ref<string | null>(null)
const resDeletingKey = ref<string | null>(null)

const addRes = async () => {
  if (!newResKey.value || !newResLabel.value || addResBusy.value) return
  addResBusy.value = true
  try {
    await issueStore.addResolution(newResKey.value.trim(), newResLabel.value, newResColor.value)
    newResKey.value = ''; newResLabel.value = ''; newResColor.value = themePrimaryHex(); newResColorTouched.value = false
    forceUpdate()
  } finally { addResBusy.value = false }
}
const startEditRes = (key: string) => {
  editingRes.value = key
  editResKey.value = key
  editResLabel.value = resolutionLabelMap[key] || key
  editResColor.value = resolutionHexMap[key] || '#6a748a'
}
const saveRes = async (oldKey: string) => {
  const newKey = editResKey.value.trim()
  const label = editResLabel.value.trim()
  if (!newKey || !label || resSavingKey.value) return
  resSavingKey.value = oldKey
  try {
    if (newKey !== oldKey) {
      await issueStore.addResolution(newKey, label, editResColor.value)
      await issueStore.removeResolution(oldKey)
    } else {
      await issueStore.addResolution(oldKey, label, editResColor.value)
    }
    editingRes.value = null; forceUpdate()
  } finally { resSavingKey.value = null }
}
const deleteRes = async (key: string) => {
  if (resDeletingKey.value) return
  if (!(await dialog.confirm({ message: t('views.settings.deleteConfirm'), danger: true }))) return
  resDeletingKey.value = key
  try { await issueStore.removeResolution(key); forceUpdate() }
  finally { resDeletingKey.value = null }
}

// resolution drag and drop
const resDragIdx = ref<number | null>(null)
const resDropIdx = ref<number | null>(null)
const onResDragStart = (idx: number, e: DragEvent) => {
  resDragIdx.value = idx
  if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(idx)) }
}
const onResDragLeave = (idx: number) => { if (resDropIdx.value === idx) resDropIdx.value = null }
const onResDrop = async (toIdx: number) => {
  const fromIdx = resDragIdx.value
  if (fromIdx === null || fromIdx === toIdx) { resDragIdx.value = null; resDropIdx.value = null; return }
  const arr = [...issueStore.resolutionOptions]
  const [moved] = arr.splice(fromIdx, 1)
  arr.splice(toIdx, 0, moved!)
  issueStore.resolutionOptions = arr
  resDragIdx.value = null
  resDropIdx.value = null
  forceUpdate()
  await issueStore.saveResolutionOrder(arr.map((key, i) => ({ key, order: i })))
}
const onResDragEnd = () => { resDragIdx.value = null; resDropIdx.value = null }
</script>

<style scoped lang="scss">
.settings-wrap {
  height: 100%;
  overflow-y: auto;
  padding: var(--space-2) 0;
}

/* Columns come from .settings-cols/.settings-col (main.scss). */

/* .card / .card-title / .card-head / .card-title-icon come from the global stylesheet (main.scss).
   Only this view's own children live below. */
.btn-seed-default {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-bottom: var(--space-4);
  padding: 4px 10px;
  font-size: var(--text-xs);
  border: 1px solid var(--neutral-300);
  border-radius: 6px;
  background: transparent;
  color: var(--neutral-700);
  cursor: pointer;
}
.btn-seed-default:hover { background: var(--neutral-100); }
.btn-seed-default:disabled { opacity: 0.6; cursor: default; }


.item-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: var(--space-4);
}

.item-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-1);
  border-radius: var(--radius-md);
  transition: background .1s, box-shadow .15s, opacity .15s;
  min-height: 40px;

  &:hover { background: var(--neutral-25); }
}

/* drag and drop */
.status-row,
.project-row {
  cursor: grab;
  border: 2px solid transparent;

  &:active { cursor: grabbing; }
  &.dragging { opacity: .4; }
  &.drag-over {
    border-color: var(--primary-400);
    background: var(--primary-50);
  }
}

.drag-handle {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  color: var(--neutral-300);
  flex-shrink: 0;
  cursor: grab;
  transition: color .1s;

  &:active { cursor: grabbing; }
}

.status-row:hover .drag-handle { color: var(--neutral-500); }

.status-dot { width: 12px; height: 12px; border-radius: 50%; flex-shrink: 0; }
.type-key-icon { width: 16px; height: 16px; flex-shrink: 0; }
.status-cat-icon { width: 11px; height: 11px; flex-shrink: 0; vertical-align: middle; margin-right: 3px; }

.status-category {
  display: inline-flex;
  align-items: center;
  font-size: var(--text-xxs);
  font-weight: 600;
  color: var(--neutral-500);
  background: var(--neutral-50);
  padding: 2px 8px;
  border-radius: var(--radius-full);

  &.cat-todo { color: var(--neutral-700); background: var(--neutral-100); }
  &.cat-doing { color: var(--primary-600); background: var(--primary-50); }
  &.cat-done { color: var(--success-dark); background: var(--success-light); }
}

.status-label {
  font-size: var(--text-sm);
  color: var(--neutral-900);
  font-weight: 500;
  flex: 1;
}

.status-code {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-500);
  background: var(--neutral-50);
  padding: 2px 6px;
  border-radius: var(--radius-sm);
}

.field-category { max-width: 140px; }

/* ComboSelect width (team/category dropdowns) */
.combo-team { width: 120px; }
.combo-category { width: 140px; }
.combo-full { width: 100%; }

.project-dot { width: 12px; height: 12px; border-radius: var(--radius-sm); flex-shrink: 0; }
.project-crm-icon { width: 15px; height: 15px; flex-shrink: 0; }
.project-name { flex: 1; font-size: var(--text-sm); color: var(--neutral-900); }
.project-prefix {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-500);
  background: var(--neutral-50);
  padding: 2px 6px;
  border-radius: var(--radius-sm);
}

.team-badge {
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--primary-600);
  background: var(--primary-50);
  padding: 2px 8px;
  border-radius: var(--radius-full);

  &.muted { color: var(--neutral-500); background: var(--neutral-50); }
}

.public-badge {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--success-600, #1a7f4b);
  background: var(--success-50, #e6f7ec);
  padding: 2px 8px;
  border-radius: var(--radius-full);
}

.confidential-badge {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--warning-dark, #b45309);
  background: var(--warning-light, #fef3c7);
  padding: 2px 8px;
  border-radius: var(--radius-full);
}

.field-name { max-width: 140px; }
.field-prefix { max-width: 80px; text-transform: uppercase; }
.field-team { max-width: 100px; }
.field-webhook { flex: 2; min-width: 0; }

.card-head-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-shrink: 0;
}
.card-head-add {
  flex-shrink: 0;
  height: 28px;
  padding: 0 10px;
  font-size: var(--text-xs);
  gap: 4px;
  svg { width: 12px; height: 12px; }
}

.add-form {
  display: flex;
  gap: var(--space-2);
  align-items: center;
  padding-top: var(--space-3);
  border-top: 1px solid var(--neutral-50);

  /* inside a form, expand row width to full card — remove max-width constraint of inline edit row */
  .field-name,
  .field-prefix,
  .field-team { max-width: none; }
  .field-name { flex: 2; }
}

/* Layout only: appearance comes from the global .field */
.field {
  flex: 1;
  min-width: 0;
}

/* Layout only: appearance comes from the global .field-sm */
.field-sm { flex: 1; }

/* Color button and project name input on one row (no color label) */
.name-color { display: flex; align-items: center; gap: var(--space-2); }
.name-color .field { flex: 1; min-width: 0; }
.field-static { font-size: var(--text-sm); color: var(--neutral-700); }
.field-static-date { color: var(--neutral-500); }

/* ── Tag management ── */
.card-desc {
  margin: 0 0 var(--space-5) 0;
}

.tag-pill-wrap {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}

.tag-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: var(--neutral-50);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-full);
  padding: 3px 8px 3px 10px;
  font-size: var(--text-sm);
}

.tag-pill-name {
  color: var(--neutral-800);
  font-weight: 500;
  font: inherit;
  font-weight: 500;
  border: none;
  background: none;
  padding: 0;
  cursor: pointer;

  &:hover { color: var(--primary-600); text-decoration: underline; }
}

.tag-pill-count {
  font-size: var(--text-xs);
  color: var(--primary-600);
  background: var(--primary-50);
  border-radius: var(--radius-full);
  padding: 0 6px;
  line-height: 18px;
  font-weight: 600;
}

.tag-pill-del {
  background: none;
  border: none;
  color: var(--neutral-400);
  font-size: var(--text-base);
  line-height: 1;
  padding: 0 2px;
  cursor: pointer;
  border-radius: var(--radius-sm);

  &:hover { color: var(--danger-base); background: var(--danger-light); }
}

.no-tags { font-size: var(--text-sm); color: var(--neutral-500); text-align: center; display: block; }
.no-projects { margin: var(--space-2) 0 0; font-size: var(--text-sm); color: var(--neutral-500); text-align: center; }

/* ── Webhook ── */
.webhook-url {
  font-size: var(--text-xs);
  color: var(--primary-500);
  background: var(--primary-50);
  padding: 2px 8px;
  border-radius: var(--radius-full);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 160px;
  flex-shrink: 1;
}

/* The row's own width decides, not the viewport: everything stays on one line while it fits, and
   the actions wrap onto a second line — still right-aligned — when it does not. */
.item-row { flex-wrap: wrap; }
.row-bottom { display: contents; }
.row-actions { display: flex; gap: var(--space-1); flex-shrink: 0; margin-left: auto; }

/* ── Archived projects section ── */
.archived-section {
  margin-top: var(--space-4);
  padding-top: var(--space-4);
  border-top: 1px solid var(--neutral-100);
}
.archived-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--neutral-500);
  margin: 0 0 var(--space-2) 0;
  svg { color: var(--neutral-400); }
}
.project-row.is-archived {
  opacity: 0.75;
  .project-name { color: var(--neutral-600); }
}

/* ── Responsive ── */
.add-form-bottom { display: contents; }

@media (max-width: 768px) {
  .add-form {
    flex-wrap: wrap;

    .field,
    .field-category { max-width: none !important; }
  }

  .field-name,
  .field-prefix,
  .field-team { max-width: none; }

  .add-form-bottom {
    display: flex;
    gap: var(--space-2);
    width: 100%;

    .field-webhook { flex: 1; min-width: 0; }
  }

  .status-row {
    .field-sm,
    .field-category { max-width: none !important; }
    .field-color,
    .field-sm:first-of-type { flex: 0 0 auto; }
    .field-category,
    .field-sm:nth-of-type(2) { flex: 1 1 auto; }
  }

  .status-label { flex: 1 1 auto; }
  .status-category,
  .status-code { flex-shrink: 0; }
}


.modal {
  background: var(--neutral-0);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xl);
  width: min(440px, 100%);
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
  gap: 0;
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

  &.inline {
    flex-direction: row;
    align-items: center;
    gap: 6px;
  }

  /* Inputs inside the modal also use the app-standard 32px, aligning with combo boxes and other
     controls. Because .field-row is a column flex, height lands on the main axis and gets ignored
     under flex compression — so force it with min-height + flex-shrink:0. */
  .field {
    width: 100%;
    min-height: 32px;
    flex-shrink: 0;
    padding: 0 12px;
  }

  &.inline .field-color {
    width: 32px;
    min-height: 32px;
    flex-shrink: 0;
  }
}

.field-label {
  font-size: var(--text-xs);
  color: var(--neutral-600);
  font-weight: 500;
}

.field-hint {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  margin-top: 2px;
}
.public-toggle {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-sm);
  cursor: pointer;
}
.public-warn {
  color: var(--warning-600, #b45309);
}
.public-warn code {
  font-size: var(--text-xs);
  word-break: break-all;
}
.public-link-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
}
.public-link {
  flex: 1;
  min-width: 0;
  padding: var(--space-1) var(--space-2);
  font-size: var(--text-xs);
  background: var(--neutral-50);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  word-break: break-all;
}
.public-link-copy {
  flex-shrink: 0;
  padding: 2px 8px;
  font-size: var(--text-xs);
  line-height: 1.4;
  min-height: 0;
}
.org-checklist {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-2);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  max-height: 160px;
  overflow-y: auto;
}
.org-check-item {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-sm);
  color: var(--neutral-800);
  cursor: pointer;
  input { cursor: pointer; }
}
</style>
