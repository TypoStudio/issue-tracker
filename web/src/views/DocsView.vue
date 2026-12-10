<template>
  <div class="page-layout it-shell" :class="{ 'mobile-doc-open': panelVisible && panelMode === 'side' }">
    <!-- Space picker in the header slot — same control the issue list uses for projects.
         The "all" slot doubles as the org space, since docs always live in one space. -->
    <!-- While a document fills a phone screen the picker has nothing to switch — the list is gone —
         and it wraps the app bar onto a second row. The issue view has the same one-row bar because
         its detail is a separate route that teleports nothing. -->
    <Teleport v-if="headerSlotReady && !docFillsScreen" to=".header-project-slot">
      <ProjectPicker
        v-model="pickerSpaceId"
        :projects="issueStore.userProjects"
        all-option
        :all-label="t('views.docs.allSpaces')"
        all-icon="layers"
        :extra-options="readOnly ? [] : [{ id: 'org', name: t('views.docs.orgSpace'), icon: 'buildings' }]"
        :counts="readOnly ? undefined : spacePickerCounts"
      />
    </Teleport>

    <!-- ── list (main area) — same shell as IssueListView: toolbar + panel ── -->
    <div v-if="showList" class="main-area">
      <div ref="toolbarRef" class="toolbar">
        <div class="toolbar-row-1">
          <div class="panel-title">
            {{ t('views.docs.documents') }}
            <span class="count">{{ displayTotal }}</span>
            <LoadingInline v-if="docStore.loading || searching" label="" />
          </div>
          <span class="cat-chip-row">
            <button
              v-for="chip in VIS_CHIPS"
              :key="chip.key"
              type="button"
              class="cat-chip"
              :class="[`vis-${chip.key}`, { active: visFilter.has(chip.key) }]"
              @click="toggleVisChip(chip.key)"
            >
              <span class="cat-dot"></span>
              {{ t(chip.labelKey) }}
            </button>
          </span>
        </div>
        <div class="filter-group">
          <div class="search-wrap">
            <input
              v-model="searchKeyword"
              type="search"
              class="field field-search"
              :placeholder="t('views.docs.searchPlaceholder')"
              @input="onSearchInput"
              @keydown.enter.prevent="onSearchEnter"
            />
            <button type="button" class="search-btn" :title="t('views.issueListView.searchTitle')" @click="runSearchNow">
              <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('search')"></svg>
            </button>
          </div>
          <AutocompleteField
            v-model="filterTags"
            :options="tagFilterOptions"
            :placeholder="t('views.issueListView.tagFilterPlaceholder')"
            multiple
            allow-free-input
          />
          <button v-if="hasActiveFilters" type="button" class="btn-reset active" :title="t('views.issueListView.resetFiltersTitle')" @click="resetFilters">
            <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('refresh')"></svg>
            {{ t('views.issueListView.resetFilters') }}
          </button>
          <button v-if="!readOnly" type="button" class="btn btn-primary desktop-create-btn" @click="startCreate(null)">
            <svg fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('plus')"></svg>
            {{ t('views.docs.newDoc') }}
          </button>
        </div>
      </div>

      <div class="panel">
        <div class="panel-scroll">
          <!-- slim header: sort controls only (GitHub-Docs-like stacked list below) -->
          <div class="gh-list-head">
            <button
              v-for="s in [
                { key: 'code', labelKey: 'views.docs.colCode' },
                { key: 'title', labelKey: 'views.docs.colTitle' },
                { key: 'updated', labelKey: 'views.docs.colUpdated' },
              ]"
              :key="s.key"
              type="button"
              class="gh-sort sortable"
              :class="{ active: sortKey === s.key }"
              @click="toggleSort(s.key as 'code' | 'title' | 'updated')"
            >
              {{ t(s.labelKey) }}
              <span v-if="sortKey === s.key" class="sort-arrow"><svg class="sort-arrow-svg" :class="{ 'is-desc': sortDir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span>
            </button>
          </div>

          <!-- skeleton rows while loading -->
          <template v-if="docStore.loading || searching">
            <div v-for="i in 5" :key="`sk-${i}`" class="gh-row sk-row">
              <Skeleton width="40%" height="15" />
              <Skeleton width="72%" height="12" style="margin-top: 7px" />
            </div>
          </template>

          <div v-else-if="!displayRows.length" class="ui-empty list-empty">
            <p>{{ searchActive ? t('views.docs.searchNoResults') : t('views.docs.noDocs') }}</p>
            <button v-if="!searchActive && !hasActiveFilters && !readOnly" type="button" class="btn btn-primary" @click="startCreate(null)">
              ＋ {{ t('views.docs.newDoc') }}
            </button>
          </div>

          <template v-else>
            <div
              v-for="node in pagedRows"
              :key="node.doc.id"
              class="gh-row"
              :class="{
                'is-active': node.doc.id === docId,
                'drop-before': dropTargetId === node.doc.id && dropPos === 'before',
                'drop-after': dropTargetId === node.doc.id && dropPos === 'after',
                'drop-inside': dropTargetId === node.doc.id && dropPos === 'inside',
              }"
              :style="{ paddingLeft: `${16 + node.depth * 18}px` }"
              :draggable="!flatMode && !readOnly"
              @dragstart="onRowDragStart(node.doc)"
              @dragend="dragId = ''; dropTargetId = ''"
              @dragover.prevent="onRowDragOver($event, node.doc)"
              @dragleave="dropTargetId === node.doc.id && (dropTargetId = '')"
              @drop.prevent="onRowDrop(node.doc)"
              @click="searchActive ? openSearchResult(node.doc) : openDoc(node.doc)"
            >
              <div class="gh-title-line">
                <button
                  v-if="!flatMode && hasChildren(node.doc.id)"
                  type="button"
                  class="tree-toggle"
                  @click.stop="toggleExpand(node.doc.id)"
                >{{ expandedIds.has(node.doc.id) ? '▾' : '▸' }}</button>
                <span v-else class="tree-toggle-spacer"></span>
                <span class="gh-title">{{ node.doc.title || t('views.docs.untitled') }}</span>
                <span v-if="node.doc.code" class="code-text code-link" @click.stop="openDocExpanded(node.doc)">{{ node.doc.code }}</span>
                <span v-if="node.doc.visibility === 'private'" class="vis-badge" :title="t('views.docs.visibilityPrivate')">🔒</span>
                <span v-else-if="node.doc.visibility === 'team'" class="vis-badge" :title="t('views.docs.visibilityTeam')">👥</span>
                <span v-if="searchActive || allSpaceMode" class="sr-space">{{ spaceName(node.doc.spaceId) }}</span>
                <span v-if="!flatMode" class="tree-actions" @click.stop>
                  <button type="button" class="tree-act" :title="t('views.docs.moveUp')" @click="moveSibling(node.doc, -1)">▲</button>
                  <button type="button" class="tree-act" :title="t('views.docs.moveDown')" @click="moveSibling(node.doc, 1)">▼</button>
                </span>
              </div>
              <p v-if="node.doc.summary" class="gh-summary">{{ node.doc.summary }}</p>
              <div class="gh-meta">
                <span v-for="tag in (node.doc.tags || []).slice(0, 3)" :key="tag" class="pill pill-sm">{{ tag }}</span>
                <span v-if="(node.doc.tags || []).length > 3" class="gh-more-tags">+{{ (node.doc.tags || []).length - 3 }}</span>
                <span class="person" @click.stop="openProfile(node.doc.createdBy)">
                  <UserAvatar :id="node.doc.createdBy || undefined" :name="node.doc.createdByName || '—'" :size="16" />
                  <span class="person-name">{{ node.doc.createdByName || '—' }}</span>
                </span>
                <span class="date-text">{{ fmtDateShort(node.doc.updatedAt) }}</span>
                <span v-if="node.doc.likeCount" class="gh-rxn">
                  <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3z"/><path d="M7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"/></svg>
                  {{ node.doc.likeCount }}
                </span>
                <span v-if="node.doc.dislikeCount" class="gh-rxn down">
                  <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3z"/><path d="M17 2h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17"/></svg>
                  {{ node.doc.dislikeCount }}
                </span>
              </div>
            </div>
          </template>
        </div>

        <!-- pagination footer (same as the issue list) -->
        <div v-if="displayTotal > 0" class="panel-foot">
          <div class="foot-left">
            <span class="foot-info">{{ (page - 1) * perPage + 1 }}–{{ Math.min(page * perPage, displayTotal) }} / {{ displayTotal }}</span>
            <select v-model.number="perPage" class="field field-xs per-page-select">
              <option v-for="n in [10, 20, 30, 50]" :key="n" :value="n">{{ n }}</option>
            </select>
          </div>
          <div class="pager">
            <button class="pg" :disabled="page <= 1" @click="page = 1">&laquo;</button>
            <button class="pg" :disabled="page <= 1" @click="page--">&lsaquo;</button>
            <template v-for="p in pageNumbers" :key="p">
              <button v-if="typeof p === 'number'" class="pg" :class="{ active: p === page }" @click="page = p">{{ p }}</button>
              <span v-else class="pg-dots">…</span>
            </template>
            <button class="pg" :disabled="page >= totalPages" @click="page++">&rsaquo;</button>
            <button class="pg" :disabled="page >= totalPages" @click="page = totalPages">&raquo;</button>
          </div>
          <div class="foot-actions">
            <template v-if="canTransfer">
              <button type="button" class="il-export-btn" data-test="docs-import-open" @click="importOpen = true">
                <span class="foot-btn-label">{{ t('views.docTransfer.importAction') }}</span>
              </button>
              <button v-if="spaceId !== 'all'" type="button" class="il-export-btn" data-test="docs-export-open" @click="exportRoot = null; exportOpen = true">
                <span class="foot-btn-label">{{ t('views.docTransfer.exportAction') }}</span>
              </button>
            </template>
            <button
              type="button"
              class="il-export-btn"
              :disabled="exporting"
              :title="t('views.issueListView.exportExcel')"
              @click="exportCsv"
            >
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('download')"></svg>
              <span class="foot-btn-label">{{ exporting ? t('views.issueListView.exporting') : t('views.issueListView.exportExcel') }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Panel resizer (side preview only) — same drag behavior as the issue list -->
    <div
      v-if="panelVisible && panelMode === 'side'"
      class="panel-resizer"
      @mousedown.prevent="startPanelResize"
    ></div>

    <!-- Popup (modal) view mode: floats over the list as an overlay -->
    <div
      v-if="panelVisible && panelMode === 'modal'"
      class="doc-overlay"
      @click="onOverlayClick"
    ></div>

    <!-- ── doc panel: side preview / full page / popup; also the new-edit form ── -->
    <aside
      v-if="panelVisible"
      ref="docPanelRef"
      class="doc-panel"
      :class="{
        'detail-panel': panelMode === 'side',
        'doc-page': panelMode === 'page',
        'doc-modal': panelMode === 'modal',
      }"
      :style="panelMode === 'side' ? { width: panelWidth + 'px' } : undefined"
    >
      <div class="dp-header">
        <div class="dp-header-left">
          <button
            v-if="!creating && !editMode && panelMode !== 'side'"
            class="back-to-list-btn"
            :title="t('common.back')"
            @click="router.back()"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('chevron-left')"></svg>
          </button>
          <span
            v-if="!creating && currentDoc?.code"
            class="dp-code dp-code-copy"
            :title="shareCopied ? t('views.issueDetailModal.copiedMark') : t('views.issueDetailModal.copyLink')"
            @click="copyShareLink"
          >
            {{ currentDoc.code }}
            <span v-if="shareCopied" class="copy-tip">{{ t('views.issueDetailModal.copied') }}</span>
          </span>
          <!-- editor header label — same as the issue register modal header -->
          <span v-if="creating || editMode" class="header-label">
            {{ creating ? (createParentId ? t('views.docs.newChildDoc') : t('views.docs.newDoc')) : t('views.docs.editDoc') }}
          </span>
          <span v-if="creating && parentDoc" class="header-parent">{{ parentDoc.code }} {{ parentDoc.title || t('views.docs.untitled') }}</span>
        </div>
        <div class="dp-header-actions">
          <template v-if="!creating && !editMode && currentDoc">
            <button class="header-btn" @click="copyShareLink" :title="shareCopied ? t('views.issueDetailModal.copiedMark') : t('views.issueDetailModal.copyLink')">
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('link')"></svg>
              <span class="hb-label">{{ shareCopied ? t('views.issueDetailModal.copied') : t('views.issueDetailModal.link') }}</span>
            </button>
            <button v-if="canTransfer" class="header-btn" data-test="doc-export-open" :title="t('views.docTransfer.exportDoc')" @click="exportRoot = { id: currentDoc.id, title: currentDoc.title }; exportOpen = true">
              <span class="hb-label">{{ t('views.docTransfer.exportDoc') }}</span>
            </button>
            <button v-if="!readOnly" class="header-btn header-btn-primary" @click="startEdit">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('edit')"></svg>
              {{ t('views.docs.edit') }}
            </button>
            <button v-if="!readOnly && !isMobile" class="header-btn header-btn-invert" @click="startCreate(currentDoc.id)">
              <svg fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('plus')"></svg>
              {{ t('views.docs.newChildDoc') }}
            </button>
            <!-- Versions toggle (history icon) — only in the desktop side preview, which has no rail -->
            <button
              v-if="!isMobile && panelMode === 'side' && !readOnly"
              class="header-btn header-icon-btn"
              :class="{ 'is-on': showVersions }"
              :title="t('views.docs.versions')"
              @click="toggleVersions"
            >
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('history')"></svg>
            </button>
            <!-- Expand (⤢) — the same outlined icon button as the issue side panel, in the same
                 order (expand → delete → ✕) -->
            <button v-if="panelMode === 'side'" class="header-btn header-icon-btn dp-expand-btn" :title="t('views.docs.viewModePage')" @click="expandDoc">
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('maximize')"></svg>
            </button>
            <!-- Delete — icon only in the side panel (like issues), with a label in expanded view -->
            <button
              v-if="canManage && !isMobile"
              class="header-btn header-btn-danger"
              :class="{ 'header-icon-btn': panelMode === 'side' }"
              :title="t('views.docs.delete')"
              @click="deleteDoc"
            >
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('trash')"></svg>
              <span v-if="panelMode !== 'side'" class="hb-label">{{ t('views.docs.delete') }}</span>
            </button>
            <!-- Mobile: the row fits three boxes, so everything past 링크/수정 moves in here. -->
            <div v-if="isMobile" class="hdr-more" @click.stop>
              <button class="header-btn header-icon-btn" :title="t('common.more')" @click="moreOpen = !moreOpen">
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('more-vertical')"></svg>
              </button>
              <div v-if="moreOpen" class="hdr-more-menu">
                <button v-if="!readOnly" type="button" class="dropdown-item" @click="moreOpen = false; startCreate(currentDoc.id)">
                  <svg fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('plus')"></svg>
                  {{ t('views.docs.newChildDoc') }}
                </button>
                <button v-if="canManage" type="button" class="dropdown-item hdr-more-danger" @click="moreOpen = false; deleteDoc()">
                  <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('trash')"></svg>
                  {{ t('views.docs.delete') }}
                </button>
              </div>
            </div>
            <!-- Close (✕) is side-preview only — expanded view has the back arrow (＜) instead -->
            <button v-if="panelMode === 'side'" class="dp-close dp-close-btn" :title="t('common.close')" @click="closeDoc">
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('close')"></svg>
            </button>
          </template>
        </div>
      </div>

      <!-- new / edit form — same shape as the issue register modal:
           title → editor → divider → props(space/visibility/tags/createdAt), footer submit -->
      <form
        v-if="creating || editMode"
        class="doc-edit-form"
        @submit.prevent="saveDoc"
        @dragover.prevent
        @dragenter="onEditorDragEnter"
        @dragleave="onEditorDragLeave"
        @drop.prevent="onEditorDrop"
      >
        <div class="dp-body doc-edit">
          <div v-if="isDragging" class="drop-overlay">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="22" height="22" v-html="actionIcon('attach')"></svg>
            <span>{{ t('views.issueRegister.dropFiles') }}</span>
          </div>
          <input
            v-model="editTitle"
            type="text"
            required
            class="title-input"
            :placeholder="t('views.docs.titlePlaceholder')"
          />

          <input
            v-model="editSummary"
            type="text"
            maxlength="300"
            class="summary-input"
            :placeholder="t('views.docs.summaryPlaceholder')"
          />

          <div class="edit-body">
            <RichEditor v-model="editBody" :placeholder="t('views.docs.bodyPlaceholder')" :assignees="issueStore.assignees" />
          </div>

          <!-- attachments — same card UI as the issue register form -->
          <div class="fa-pending-wrap">
            <div class="fa-header">
              <span class="fa-label">{{ t('views.issueRegisterModal.label.attachments') }}
                <span v-if="totalFileCount" class="fa-count">{{ totalFileCount }}/10</span>
              </span>
              <label v-if="totalFileCount < 10" class="fa-add-btn">
                <input type="file" multiple class="fa-input" @change="onPendingFileSelect" />
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('plus')"></svg>
                {{ t('views.issueRegisterModal.actions.addFile') }}
              </label>
            </div>
            <div v-if="!existingAttachments.length && !pendingFiles.length" class="ui-empty fa-empty">{{ t('views.issueRegisterModal.placeholder.none') }}</div>
            <div v-else class="fa-scroll">
              <div class="fa-cards">
                <!-- existing files (edit mode) -->
                <div v-for="att in existingAttachments" :key="att.id" class="fa-card">
                  <div v-if="isImage(att.contentType)" class="fa-thumb">
                    <img :src="attThumbs[att.id] || ''" :alt="att.fileName" />
                  </div>
                  <div v-else class="fa-thumb fa-thumb-icon">
                    <span class="fa-ext">{{ getExt(att.fileName) }}</span>
                  </div>
                  <div class="fa-card-info">
                    <span class="fa-card-name" :title="att.fileName">{{ att.fileName }}</span><span class="fa-card-size">{{ formatFileSize(att.fileSize) }}</span>
                  </div>
                  <button type="button" class="fa-card-del" @click="markDeleteAttachment(att.id)">&times;</button>
                </div>
                <!-- new files -->
                <div v-for="(f, i) in pendingFiles" :key="'new-' + i" class="fa-card fa-card-new">
                  <div v-if="isImageFile(f)" class="fa-thumb">
                    <img :src="pendingThumbs[i] || ''" :alt="f.name" />
                  </div>
                  <div v-else class="fa-thumb fa-thumb-icon">
                    <span class="fa-ext">{{ getExt(f.name) }}</span>
                  </div>
                  <div class="fa-card-info">
                    <span class="fa-card-name" :title="f.name">{{ f.name }}</span><span class="fa-card-size">{{ formatFileSize(f.size) }}</span>
                  </div>
                  <span class="fa-new-badge">NEW</span>
                  <button type="button" class="fa-card-del" @click="pendingFiles.splice(i, 1)">&times;</button>
                </div>
              </div>
            </div>
            <div v-if="pendingError" class="fa-error">{{ pendingError }}</div>
          </div>

          <div class="divider"></div>

          <div class="props">
            <!-- space (project) -->
            <div class="prop-row">
              <span class="prop-label">{{ t('views.docs.spaces') }}</span>
              <div class="prop-value">
                <!-- editing an existing doc: picking another space moves it (with its subtree) on save -->
                <ProjectPicker
                  v-model="spacePickerValue"
                  :projects="issueStore.userProjects"
                  all-option
                  :all-label="t('views.docs.orgSpace')"
                  all-icon="buildings"
                  :disabled="creating && !!createParentId"
                />
              </div>
            </div>

            <!-- visibility -->
            <div class="prop-row">
              <span class="prop-label">{{ t('views.docs.visibility') }}</span>
              <div class="prop-value">
                <select v-model="editVisibility" class="field field-sm" :disabled="editMode && !canManage">
                  <option value="org">{{ t('views.docs.visibilityOrg') }}</option>
                  <option value="team">{{ t('views.docs.visibilityTeam') }}</option>
                  <option value="private">{{ t('views.docs.visibilityPrivate') }}</option>
                </select>
                <span v-if="editVisibility === 'team'" class="team-checks">
                  <label v-for="tm in issueStore.teams" :key="tm.id" class="team-check">
                    <input
                      type="checkbox"
                      :checked="editTeamIds.includes(tm.id)"
                      :disabled="editMode && !canManage"
                      @change="toggleEditTeam(tm.id, $event)"
                    />
                    <span>{{ tm.name }}</span>
                  </label>
                </span>
              </div>
            </div>

            <!-- tags — comma-separated input + suggestion chips (same as the issue form) -->
            <div class="prop-row">
              <span class="prop-label">{{ t('views.docs.colTags') }}</span>
              <div class="tag-field">
                <div class="tag-input-row">
                  <input v-model="editTagsInput" type="text" :placeholder="t('views.issueRegisterModal.placeholder.tagsHint')" class="tag-input" />
                  <svg class="tag-chevron" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-down')"></svg>
                </div>
                <div v-if="editTagSuggestions.length" class="tag-suggest">
                  <button v-for="tg in editTagSuggestions" :key="tg" type="button" class="tag-suggest-chip" @click="addEditTag(tg)">{{ tg }}</button>
                </div>
              </div>
            </div>

            <!-- created at (edit mode only) -->
            <div v-if="editMode && currentDoc?.createdAt" class="prop-row">
              <span class="prop-label">{{ t('views.issueRegisterModal.label.createdAt') }}</span>
              <span class="prop-value-ro">{{ fmtDate(currentDoc.createdAt) }}</span>
            </div>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-text" :disabled="saving" @click="cancelEdit">{{ t('views.docs.cancel') }}</button>
          <button type="submit" class="btn btn-primary" :disabled="saving">
            <span v-if="saving" class="btn-spin"></span>
            <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('save')"></svg>
            {{ t('views.docs.save') }}
          </button>
        </div>
      </form>

      <!-- view — full page uses a GitHub-Docs-like 3-column layout (nav | article | toc) -->
      <!-- Expanded view (both full page and popup) is the article plus the right rail -->
      <div v-else class="dp-body" :class="{ 'docs-layout': panelMode !== 'side' }">
        <LoadingInline v-if="docLoading" block :label="t('common.loadingDefault')" />

        <div v-else-if="!currentDoc" class="ui-empty">{{ t('views.docs.searchNoResults') }}</div>

        <template v-else>
          <!-- left docs nav (full-page view only, collapsible — once collapsed, the [>] before the
               breadcrumb expands it again) -->
          <nav v-if="panelMode === 'page' && !navCollapsed" class="docs-nav">
            <div class="docs-nav-title">
              <span class="docs-nav-title-text">{{ spaceName(spaceId) }}</span>
              <button type="button" class="mini-btn" :title="t('views.docs.documents')" @click="toggleNavRail">
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-left')"></svg>
              </button>
            </div>
            <div
              v-for="node in visibleNodes"
              :key="node.doc.id"
              class="docs-nav-item"
              :class="{ active: node.doc.id === docId }"
              :style="{ paddingLeft: `${10 + node.depth * 12}px` }"
              @click="openDocExpanded(node.doc)"
            >
              <button
                v-if="hasChildren(node.doc.id)"
                type="button"
                class="tree-toggle"
                @click.stop="toggleExpand(node.doc.id)"
              >{{ expandedIds.has(node.doc.id) ? '▾' : '▸' }}</button>
              <span v-else class="tree-toggle-spacer"></span>
              <span class="docs-nav-label">{{ node.doc.title || t('views.docs.untitled') }}</span>
            </div>
          </nav>

          <article class="docs-article">
          <div class="docs-article-head">
          <nav class="docs-breadcrumb">
            <button
              v-if="panelMode === 'page' && navCollapsed"
              type="button"
              class="crumb-expand"
              :title="t('views.docs.documents')"
              @click="toggleNavRail"
            >
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-right')"></svg>
            </button>
            <span class="crumb crumb-link" @click="closeDoc">{{ spaceName(spaceId) }}</span>
            <template v-for="b in breadcrumbs" :key="b.id">
              <span class="crumb-sep">/</span>
              <span class="crumb crumb-link" @click="openDocExpanded(b)">{{ b.title || t('views.docs.untitled') }}</span>
            </template>
            <span class="crumb-sep">/</span>
            <span class="crumb crumb-current">{{ currentDoc.title || t('views.docs.untitled') }}</span>
          </nav>

          <h1 class="dp-title">{{ currentDoc.title || t('views.docs.untitled') }}</h1>
          </div>
          <p v-if="currentDoc.summary" class="docs-intro">{{ currentDoc.summary }}</p>

          <div class="doc-meta">
            <span v-if="currentDoc.importedFrom" class="pill pill-sm" :title="t('views.issueTransfer.importedTooltip')" data-test="doc-imported">{{ t('views.issueTransfer.imported') }}</span>
            <span class="meta-people">
              <span class="person" :title="t('views.docs.author')" @click="openProfile(currentDoc.createdBy)">
                <UserAvatar :id="currentDoc.createdBy || undefined" :name="currentDoc.createdByName || '—'" :size="20" />
                <span class="person-name">{{ currentDoc.createdByName || '—' }}</span>
              </span>
              <span
                v-if="currentDoc.updatedBy && currentDoc.updatedBy !== currentDoc.createdBy"
                class="person"
                :title="t('views.docs.lastEditor')"
                @click="openProfile(currentDoc.updatedBy)"
              >
                <UserAvatar :id="currentDoc.updatedBy || undefined" :name="currentDoc.updatedByName || '—'" :size="20" />
                <span class="person-name">{{ currentDoc.updatedByName || '—' }}</span>
              </span>
              <span class="meta-edited">{{ fmtDate(currentDoc.updatedAt) }}</span>
            </span>
          </div>

          <div class="doc-body markup-body" v-html="rendered.html"></div>

          <!-- tags + visibility (read-only) — the footer area below the body -->
          <div class="doc-tags doc-props-footer">
            <span v-for="tag in currentDoc.tags || []" :key="tag" class="pill pill-sm tag-pill">
              {{ tag }}
              <button v-if="!readOnly" type="button" class="tag-remove" :title="t('common.delete')" @click="removeTag(tag)">×</button>
            </span>
            <input
              v-if="!readOnly"
              v-model="tagInput"
              type="text"
              class="tag-quick-input"
              :placeholder="t('views.docs.addTag')"
              @keydown.enter.prevent="onTagKeydown"
            />
          </div>
          <div class="doc-visibility">
            <label>{{ t('views.docs.visibility') }}</label>
            <span class="pill pill-sm">{{ visibilityLabel }}</span>
            <span v-if="(currentDoc.visibility || 'org') === 'team' && visibleTeamNames" class="vis-teams">{{ visibleTeamNames }}</span>
          </div>

          <!-- attachments — same chip/thumb UI as issue comments -->
          <div v-if="currentDoc.attachments?.length" class="doc-attachments">
            <label>{{ t('views.issueRegisterModal.label.attachments') }}</label>
            <div class="dp-comment-attachments">
              <template v-for="att in currentDoc.attachments" :key="att.id">
                <span v-if="isImage(att.contentType)" class="cmt-att-thumb-wrap">
                  <a class="cmt-att-thumb" @click.prevent="openDocAttachment(att)" :title="att.fileName">
                    <img v-if="docThumbs[att.id]" :src="docThumbs[att.id]" :alt="att.fileName" />
                  </a>
                </span>
                <span v-else class="cmt-att-chip">
                  <a class="cmt-att-chip-link" @click.prevent="openDocAttachment(att)">
                    <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('attach')"></svg>
                    <span>{{ att.fileName }}</span>
                  </a>
                </span>
              </template>
            </div>
          </div>

          <!-- "Was this page helpful?" — GitHub Docs feedback -->
          <section v-if="!readOnly" class="doc-feedback">
            <span class="feedback-q">{{ t('views.docs.feedbackQuestion') }}</span>
            <div class="feedback-btns">
              <button type="button" class="feedback-btn up" :class="{ active: reactions.mine === 'like' }" @click="react('like')">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="15" height="15"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3z"/><path d="M7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"/></svg>
                {{ reactions.like }}
              </button>
              <button type="button" class="feedback-btn down" :class="{ active: reactions.mine === 'dislike' }" @click="react('dislike')">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="15" height="15"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3z"/><path d="M17 2h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17"/></svg>
                {{ reactions.dislike }}
              </button>
            </div>
          </section>

          <!-- Mobile: the bottom switches between comment and version tabs, as in the issue view -->
          <div v-if="isMobile && !readOnly" class="mobile-tab-bar">
            <button type="button" class="mobile-tab" :class="{ active: mobileTab === 'comments' }" @click="mobileTab = 'comments'">
              {{ t('views.docs.comments') }} <span class="mobile-tab-count">{{ comments.length }}</span>
            </button>
            <button type="button" class="mobile-tab" :class="{ active: mobileTab === 'versions' }" @click="mobileTab = 'versions'">
              {{ t('views.docs.versions') }} <span class="mobile-tab-count">{{ versions.length }}</span>
            </button>
          </div>

          <!-- comments — same look as the issue side panel's comments (dp-comment-*) -->
          <section v-if="!readOnly" v-show="!isMobile || mobileTab === 'comments'" class="doc-comments">
            <div class="section-label">{{ t('views.docs.comments') }} ({{ comments.length }})</div>
            <div v-if="!comments.length" class="section-empty">{{ t('views.docs.noComments') }}</div>
            <div v-for="c in comments" :key="c.id" class="dp-comment-item">
              <UserAvatar class="dp-comment-avatar" :id="c.authorId || undefined" :name="c.authorName || '—'" :size="24" />
              <div class="dp-comment-body">
                <div class="dp-comment-meta">
                  <strong class="comment-user-link" @click="openProfile(c.authorId)">{{ c.authorName || '—' }}</strong>
                  <span v-if="c.importedMarker" class="pill pill-sm" :title="t('views.issueTransfer.importedTooltip')" data-test="comment-imported">{{ t('views.issueTransfer.imported') }}</span>
                  <span>{{ formatRelative(c.ts) }}{{ c.updatedAt ? ` (${t('views.issueDetailModal.edited')})` : '' }}</span>
                  <span v-if="canEditComment(c) || canDeleteComment(c)" class="dp-comment-actions">
                    <button v-if="canEditComment(c)" type="button" class="dp-comment-action-btn" @click="startEditComment(c)">
                      <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('edit')"></svg>
                      {{ t('views.issueDetailModal.editComment') }}
                    </button>
                    <button v-if="canDeleteComment(c)" type="button" class="dp-comment-action-btn danger" @click="removeComment(c)">{{ t('common.delete') }}</button>
                  </span>
                </div>
                <div v-if="editingCommentId === c.id" v-file-drop="onEditCommentDrop" class="comment-edit-area">
                  <textarea v-model="editingCommentText" class="comment-textarea" rows="2" @paste="onEditCommentPaste"></textarea>
                  <div v-if="editingCommentNewFiles.length" class="dp-comment-pending">
                    <span v-for="(f, i) in editingCommentNewFiles" :key="i" class="cmt-att-chip">
                      <span>{{ f.name }}</span>
                      <button type="button" class="cmt-att-remove" @click="editingCommentNewFiles.splice(i, 1)" :title="t('views.issueDetailModal.removeAttachment')">&times;</button>
                    </span>
                  </div>
                  <div v-if="editingCommentAttachments.length" class="dp-comment-attachments">
                    <template v-for="att in editingCommentAttachments" :key="att.id">
                      <span v-if="isImage(att.contentType)" class="cmt-att-thumb-wrap">
                        <a class="cmt-att-thumb" @click.prevent="openCommentAttachment(c.id, att)" :title="att.fileName">
                          <img v-if="commentThumbs[att.id]" :src="commentThumbs[att.id]" :alt="att.fileName" />
                        </a>
                        <button type="button" class="cmt-att-thumb-remove cmt-att-thumb-remove-edit" @click.stop="removeEditingAttachment(att.id)" :title="t('views.issueDetailModal.deleteAttachment')">&times;</button>
                      </span>
                      <span v-else class="cmt-att-chip">
                        <a class="cmt-att-chip-link" @click.prevent="openCommentAttachment(c.id, att)">
                          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('attach')"></svg>
                          <span>{{ att.fileName }}</span>
                        </a>
                        <button type="button" class="cmt-att-remove" @click.stop="removeEditingAttachment(att.id)" :title="t('views.issueDetailModal.deleteAttachment')">&times;</button>
                      </span>
                    </template>
                  </div>
                  <div class="comment-edit-btns">
                    <button type="button" class="comment-submit" :disabled="editCommentSaving || (!editingCommentText.trim() && !editingCommentAttachments.length && !editingCommentNewFiles.length)" @click="saveEditComment(c)">
                      <span v-if="editCommentSaving" class="btn-spin"></span>
                      <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('save')"></svg>
                      {{ t('common.save') }}
                    </button>
                    <button type="button" class="comment-cancel" :disabled="editCommentSaving" @click="cancelEditComment">{{ t('common.cancel') }}</button>
                  </div>
                </div>
                <div v-else class="dp-comment-content" @click="onMentionClick" v-html="renderMention(c.body)"></div>
                <div v-if="editingCommentId !== c.id && c.attachments?.length" class="dp-comment-attachments">
                  <template v-for="att in c.attachments" :key="att.id">
                    <span v-if="isImage(att.contentType)" class="cmt-att-thumb-wrap">
                      <a class="cmt-att-thumb" @click.prevent="openCommentAttachment(c.id, att)" :title="att.fileName">
                        <img v-if="commentThumbs[att.id]" :src="commentThumbs[att.id]" :alt="att.fileName" />
                      </a>
                      <button v-if="canEditComment(c)" type="button" class="cmt-att-thumb-remove" @click.stop="removeCommentAttachment(c, att.id)" :title="t('views.issueDetailModal.deleteAttachment')">&times;</button>
                    </span>
                    <span v-else class="cmt-att-chip">
                      <a class="cmt-att-chip-link" @click.prevent="openCommentAttachment(c.id, att)">
                        <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('attach')"></svg>
                        <span>{{ att.fileName }}</span>
                      </a>
                      <button v-if="canEditComment(c)" type="button" class="cmt-att-remove" @click.stop="removeCommentAttachment(c, att.id)" :title="t('views.issueDetailModal.deleteAttachment')">&times;</button>
                    </span>
                  </template>
                </div>
              </div>
            </div>
            <!-- Same card as the issue view's composer (`cmt-composer`, main.scss). -->
            <form v-file-drop="onCommentDrop" class="cmt-composer dp-comment-composer" @submit.prevent="submitComment">
              <div v-if="commentFiles.length" class="dp-comment-pending">
                <span v-for="(f, i) in commentFiles" :key="i" class="cmt-att-chip">
                  <span>{{ f.name }}</span>
                  <button type="button" class="cmt-att-remove" @click="commentFiles.splice(i, 1)" :title="t('views.issueDetailModal.removeAttachment')">&times;</button>
                </span>
              </div>
              <div class="cmt-composer-row">
                <UserAvatar :id="authStore.currentUser?.userId || ''" :name="authStore.currentUser?.name || ''" :size="24" :fallback-letter="authStore.currentUser?.name?.charAt(0) || '?'" class="comment-avatar" />
                <div class="dp-mention-wrap">
                  <textarea
                    ref="commentTextarea"
                    v-model="commentInput"
                    class="cmt-composer-input"
                    rows="1"
                    :placeholder="t('views.docs.commentPlaceholder')"
                    @input="onCommentTextareaInput"
                    @keydown="onCommentKeydown"
                    @paste="onCommentPaste"
                  ></textarea>
                  <MentionDropdown :open="mentionOpen" :items="mentionFiltered" :active-index="mentionIdx" placement="top" @select="selectMention" />
                </div>
              </div>
              <div class="cmt-composer-bar">
                <label class="cmt-composer-icon" :title="t('views.issueDetailModal.addAttachment')">
                  <input type="file" multiple class="dp-comment-attach-input" @change="onCommentFiles" />
                  <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="17" height="17" v-html="actionIcon('plus')"></svg>
                </label>
                <button type="submit" class="cmt-composer-send" :title="t('views.docs.commentSubmit')" :aria-label="t('views.docs.commentSubmit')" :disabled="commentSubmitting || (!commentInput.trim() && !commentFiles.length)">
                  <span v-if="commentSubmitting" class="btn-spin"></span>
                  <svg v-else fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="15" height="15" v-html="actionIcon('send')"></svg>
                </button>
              </div>
            </form>
          </section>

          <section class="doc-backlinks">
                <div class="section-label">{{ t('views.docs.backlinks') }}</div>
                <div v-if="!backlinks.length" class="section-empty">{{ t('views.docs.noBacklinks') }}</div>
                <button
                  v-for="b in backlinks"
                  :key="b.id"
                  type="button"
                  class="backlink-item"
                  @click="router.push(docsRoute({ spaceId: b.spaceId, docId: b.id }))"
                >
                  {{ b.title }} <span class="sr-space">{{ spaceName(b.spaceId) }}</span>
                </button>
              </section>

          <!-- ── versions: the mobile tab's content / a drawer in the desktop side panel and popup
               (full page uses the right rail) ── -->
          <aside
            v-if="(isMobile && mobileTab === 'versions') || (!isMobile && panelMode === 'side' && showVersions)"
            class="versions-drawer"
          >
            <div class="section-label">
              {{ t('views.docs.versions') }}
              <button v-if="!isMobile" type="button" class="mini-btn" @click="toggleVersions">✕</button>
            </div>
            <LoadingInline v-if="versionsLoading" block :label="t('common.loadingDefault')" />
            <div v-else-if="!versions.length" class="section-empty">{{ t('views.docs.noVersions') }}</div>
            <div v-else class="version-list">
              <button
                v-for="v in versions"
                :key="v.ts"
                type="button"
                class="version-item"
                :class="{ active: selectedVersion?.ts === v.ts }"
                @click="openVersion(v.ts)"
              >
                <span class="ver-ts">{{ fmtDate(v.ts) }}</span>
                <span class="ver-by">{{ v.updatedByName || '—' }}</span>
                <span v-if="v.importedMarker" class="pill pill-sm" :title="t('views.issueTransfer.importedTooltip')" data-test="version-imported">{{ t('views.issueTransfer.imported') }}</span>
                <span class="ver-title">{{ v.title }}</span>
              </button>
            </div>
          </aside>

          <!-- version detail — shown below the body regardless of whether it was picked from the
               rail, the drawer or the mobile tab -->
          <div v-if="selectedVersion && (!isMobile || mobileTab === 'versions')" class="version-detail">
            <div class="version-actions">
              <button type="button" class="btn btn-sm btn-ghost" :class="{ 'is-on': versionMode === 'view' }" @click="versionMode = 'view'">{{ t('views.docs.versionView') }}</button>
              <button type="button" class="btn btn-sm btn-ghost" :class="{ 'is-on': versionMode === 'diff' }" @click="versionMode = 'diff'">{{ t('views.docs.diff') }}</button>
              <button type="button" class="btn btn-sm btn-primary" @click="restoreVersion">{{ t('views.docs.restore') }}</button>
            </div>
            <div v-if="versionMode === 'view'" class="doc-body markup-body version-body" v-html="renderedVersionHtml"></div>
            <div v-else class="diff-body">
              <div
                v-for="(line, i) in diffResult"
                :key="i"
                class="diff-line"
                :class="line.type"
              ><span class="diff-mark">{{ line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' ' }}</span>{{ line.text }}</div>
            </div>
          </div>
          </article>

          <!-- right rail: table of contents + version history (full page and popup; collapsible and
               drag-resizable) -->
          <template v-if="panelMode !== 'side' && !tocCollapsed">
            <div class="rail-resizer" @mousedown.prevent="startTocResize"></div>
            <nav class="doc-toc" :style="{ width: tocWidth + 'px' }">
              <template v-if="rendered.toc.length >= 2">
                <div class="section-label">
                  {{ t('views.docs.toc') }}
                  <button type="button" class="mini-btn" :title="t('views.docs.toc')" @click="toggleTocRail">
                    <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-right')"></svg>
                  </button>
                </div>
                <a
                  v-for="item in rendered.toc"
                  :key="item.id"
                  class="toc-item"
                  :class="`lv-${item.level}`"
                  @click.prevent="scrollToHeading(item.id)"
                >{{ item.text }}</a>
              </template>
              <div class="section-label rail-ver-label">
                {{ t('views.docs.versions') }}
                <button v-if="rendered.toc.length < 2" type="button" class="mini-btn" :title="t('views.docs.versions')" @click="toggleTocRail">
                  <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-right')"></svg>
                </button>
              </div>
              <div v-if="!versions.length" class="section-empty">{{ t('views.docs.noVersions') }}</div>
              <div v-else class="rail-version-list">
                <button
                  v-for="v in versions"
                  :key="v.ts"
                  type="button"
                  class="rail-ver-item"
                  :class="{ active: selectedVersion?.ts === v.ts }"
                  @click="openVersion(v.ts)"
                >
                  <span class="rail-ver-ts">{{ fmtDate(v.ts) }}</span>
                  <span class="rail-ver-by">{{ v.updatedByName || '—' }}</span>
                  <span v-if="v.importedMarker" class="pill pill-sm" :title="t('views.issueTransfer.importedTooltip')" >{{ t('views.issueTransfer.imported') }}</span>
                </button>
              </div>
            </nav>
          </template>
          <button
            v-else-if="panelMode !== 'side'"
            type="button"
            class="rail-expand rail-toc"
            :title="t('views.docs.toc')"
            @click="toggleTocRail"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('chevron-left')"></svg>
          </button>
        </template>
      </div>
    </aside>

    <!-- attachment preview (same viewer as issue attachments) -->
    <ImageLightbox :src="lightboxSrc" :fileName="lightboxName" :contentType="lightboxType" @close="closeLightbox" />
  </div>
  <DocsExportModal v-if="exportOpen" :space-id="exportRoot ? (currentDoc?.spaceId || spaceId) : spaceId" :space-name="spaceName(spaceId)" :root="exportRoot" @close="exportOpen = false" />
  <DocsImportModal v-if="importOpen" :initial-space-id="spaceId" @close="importOpen = false" @imported="onDocsImported" />
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick, type Ref } from 'vue'
import { useRoute, useRouter, onBeforeRouteLeave } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useDocStore, type Doc, type DocVersion, type DocBacklink, type DocComment, type DocReactions, type DocAttachment } from '@/stores/docStore'
import { useIssueStore } from '@/stores/issueStore'
import { useIssueViewStore } from '@/stores/issueViewStore'
import { useAuthStore } from '@/stores/authStore'
import { useOrgStore } from '@/stores/orgStore'
import { useDialog } from '@/stores/dialogStore'
import { useToggleModalDismiss } from '@/composables/useModalDismiss'
import LoadingInline from '@/components/LoadingInline.vue'
import RichEditor from '@/components/RichEditor.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import ProjectPicker from '@/components/ProjectPicker.vue'
import Skeleton from '@/components/Skeleton.vue'
import AutocompleteField from '@/components/AutocompleteField.vue'
import MentionDropdown from '@/components/MentionDropdown.vue'
import ImageLightbox from '@/components/ImageLightbox.vue'
import DocsExportModal from '@/components/DocsExportModal.vue'
import DocsImportModal from '@/components/DocsImportModal.vue'
import { marked } from 'marked'
import { actionIcon } from '@/utils/uiIcons'
import { formatDate } from '@/i18n/format'
import { downloadCsv, toLocalTimestamp } from '@/utils/csv'
import { renderMarkup, markdownToHtml, sanitizeHtml, linkIssueCodes, joinSplitTableRows } from '@/utils/jiraMarkup'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const docStore = useDocStore()
const issueStore = useIssueStore()
const issueViewStore = useIssueViewStore()
const authStore = useAuthStore()
const orgStore = useOrgStore()
const dialog = useDialog()

// ── route-derived state ──
const spaceId = ref('org')
const docId = computed(() => (typeof route.params.docId === 'string' ? route.params.docId : ''))

// The same view serves the signed-in route ('docs') and the anonymous public one ('public-docs').
// Navigations stay on whichever is active, merging the current params so the public route keeps
// its :prefix.
const docsRoute = (params: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  name: route.name === 'public-docs' ? 'public-docs' : 'docs',
  params: { ...route.params, docId: undefined, ...params },
  ...extra,
})

// Readiness flag for teleporting into the header project slot (.header-project-slot) — only teleport
// once the target exists in the DOM, otherwise Teleport mounts against a null target and crashes.
const headerSlotReady = ref(false)
onMounted(async () => {
  for (let i = 0; i < 10; i++) {
    if (typeof document !== 'undefined' && document.querySelector('.header-project-slot')) break
    await nextTick()
  }
  headerSlotReady.value = true
})

const currentDoc = ref<Doc | null>(null)
const docLoading = ref(false)

const editMode = ref(false)
const editTitle = ref('')
const editSummary = ref('')
const editBody = ref('')
const saving = ref(false)

const backlinks = ref<DocBacklink[]>([])

// ── view flow (mirrors IssueListView): list → row click = side preview (?view=side) →
// second click on the same row = expanded view. The step lives in the ROUTE so the
// browser back button walks expanded → side → list. Expanded rendering follows the
// user's issue view-mode setting: 'page' fills the row, 'modal' opens as a popup.
// Direct loads (share link, profile link, backlinks) have no ?view=side → expanded.
const popupPreferred = computed(() => issueViewStore.mode === 'modal')
// The side-preview step is pointless on mobile — always go straight to the expanded view.
const isMobile = ref(typeof window !== 'undefined' && window.innerWidth <= 900)
function onViewportResize() {
  isMobile.value = window.innerWidth <= 900
}
onMounted(() => window.addEventListener('resize', onViewportResize))
onUnmounted(() => window.removeEventListener('resize', onViewportResize))

// Overflow menu for the actions that no longer fit the phone header.
const moreOpen = ref(false)
const closeMore = () => { moreOpen.value = false }
watch(isMobile, (m) => { if (!m) moreOpen.value = false })
onMounted(() => document.addEventListener('click', closeMore))
onUnmounted(() => document.removeEventListener('click', closeMore))

const expanded = computed(() => !!docId.value && (route.query.view !== 'side' || isMobile.value))

// ── new/edit form state — space(project)·visibility(+teams)·tags live in the form,
// same fields the issue register form carries.
const creating = ref(false)
const createParentId = ref<string | null>(null)
const createSpaceId = ref('org')
const editVisibility = ref<'org' | 'team' | 'private'>('org')
const editTeamIds = ref<string[]>([])

function startCreate(parentId: string | null) {
  createParentId.value = parentId
  // 'all' is a listing mode — new docs default to the org space there.
  createSpaceId.value = allSpaceMode.value ? 'org' : spaceId.value
  editTitle.value = ''
  editSummary.value = ''
  editBody.value = ''
  editVisibility.value = 'org'
  editTeamIds.value = []
  editTagsInput.value = ''
  resetEditorAttachments()
  restoreDraft()
  editorBaseline = editorSnapshot()
  creating.value = true
}

function toggleEditTeam(teamId: string, e: Event) {
  const checked = (e.target as HTMLInputElement).checked
  editTeamIds.value = checked
    ? [...new Set([...editTeamIds.value, teamId])]
    : editTeamIds.value.filter((id) => id !== teamId)
}

// ── editor attachments (same flow as the issue register form) ──
const pendingFiles = ref<File[]>([])
const pendingThumbs = ref<Record<number, string>>({})
const pendingError = ref('')
const deletedAttachmentIds = ref<string[]>([])
const attThumbs = ref<Record<string, string>>({})
let pendingObjectUrls: string[] = []

const isImage = (contentType?: string) => !!contentType && contentType.startsWith('image/')
const isImageFile = (f: File) => f.type.startsWith('image/')
const getExt = (fileName: string) => {
  const ext = fileName.split('.').pop()?.toUpperCase() || '?'
  return ext.length > 4 ? ext.slice(0, 4) : ext
}
const formatFileSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)}KB`
  return `${(bytes / 1048576).toFixed(1)}MB`
}

const existingAttachments = computed(() =>
  (editMode.value && currentDoc.value ? currentDoc.value.attachments || [] : []).filter(
    (a) => !deletedAttachmentIds.value.includes(a.id),
  ),
)
const totalFileCount = computed(() => existingAttachments.value.length + pendingFiles.value.length)

// Per-project upload size limit (org space uses the default); the server re-validates.
const maxFileMb = computed(() => {
  const sid = creating.value ? createSpaceId.value : spaceId.value
  const mb = issueStore.projects.find((p) => p.id === sid)?.maxFileSizeMb
  return mb && mb > 0 ? mb : 3
})
const maxFileBytes = computed(() => maxFileMb.value * 1024 * 1024)

const addPendingFiles = (files: File[]) => {
  pendingError.value = ''
  const remaining = 10 - totalFileCount.value
  if (files.length > remaining) {
    pendingError.value = t('views.issueRegisterModal.errors.maxFiles', { n: remaining })
    return
  }
  const oversize = files.find((f) => f.size > maxFileBytes.value)
  if (oversize) {
    pendingError.value = t('views.issueRegisterModal.errors.fileTooLarge', { name: oversize.name, mb: maxFileMb.value })
    return
  }
  pendingFiles.value.push(...files)
}
const onPendingFileSelect = (e: Event) => {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (files.length) addPendingFiles(files)
}
const markDeleteAttachment = (id: string) => { deletedAttachmentIds.value.push(id) }

const revokePendingObjectUrls = () => {
  pendingObjectUrls.forEach((url) => URL.revokeObjectURL(url))
  pendingObjectUrls = []
}
// generate image previews for pending files
watch(pendingFiles, (files) => {
  revokePendingObjectUrls()
  const next: Record<number, string> = {}
  files.forEach((f, i) => {
    if (isImageFile(f)) {
      const url = URL.createObjectURL(f)
      pendingObjectUrls.push(url)
      next[i] = url
    }
  })
  pendingThumbs.value = next
}, { deep: true })
onUnmounted(revokePendingObjectUrls)

// thumbnails of existing image attachments while editing
const loadEditorThumbs = async () => {
  const doc = currentDoc.value
  if (!doc) return
  for (const att of doc.attachments || []) {
    if (isImage(att.contentType) && !attThumbs.value[att.id]) {
      try { attThumbs.value[att.id] = await docStore.getDocAttachmentUrl(spaceId.value, doc.id, att.id) } catch { /* ignore */ }
    }
  }
}

const resetEditorAttachments = () => {
  pendingFiles.value = []
  deletedAttachmentIds.value = []
  pendingError.value = ''
}

// ── drag-and-drop attachments (editor form) ──
const isDragging = ref(false)
let dragCounter = 0
const onEditorDragEnter = (e: DragEvent) => {
  if (!e.dataTransfer?.types.includes('Files')) return
  dragCounter++
  isDragging.value = true
}
const onEditorDragLeave = () => {
  dragCounter--
  if (dragCounter === 0) isDragging.value = false
}
const onEditorDrop = (e: DragEvent) => {
  dragCounter = 0
  isDragging.value = false
  const files = Array.from(e.dataTransfer?.files || [])
  if (files.length) addPendingFiles(files)
}

// ── tags — comma-separated input + suggestion chips, same behavior as the issue form ──
const editTagsInput = ref('')
const allTags = ref<string[]>([])
const parseEditTags = () => editTagsInput.value.split(',').map((s) => s.trim())
const editTagSet = computed(() => new Set(parseEditTags().filter(Boolean)))
const editTagPartial = computed(() => {
  const parts = parseEditTags()
  const last = parts[parts.length - 1] || ''
  return editTagsInput.value.endsWith(',') ? '' : last.toLowerCase()
})
const editTagSuggestions = computed(() => {
  const used = editTagSet.value
  const partial = editTagPartial.value
  return allTags.value.filter((tg) => !used.has(tg) && (!partial || tg.toLowerCase().includes(partial)))
})
function addEditTag(tg: string) {
  const parts = parseEditTags()
  // remove the trailing partial ONLY if the user is currently typing it
  // (a committed tag that exists in allTags must not be popped).
  const lastPart = parts[parts.length - 1]
  if (parts.length && !editTagsInput.value.endsWith(',') && lastPart && !allTags.value.includes(lastPart)) {
    parts.pop()
  }
  const filtered = parts.filter(Boolean)
  if (!filtered.includes(tg)) filtered.push(tg)
  editTagsInput.value = filtered.join(', ') + ', '
}

// space(project) picker — ProjectPicker's all-option('') maps to the org space.
const spacePickerValue = computed({
  get: () => (createSpaceId.value === 'org' ? '' : createSpaceId.value),
  set: (v: string) => { createSpaceId.value = v || 'org' },
})

const parentDoc = computed(() =>
  createParentId.value ? docStore.docs.find((d) => d.id === createParentId.value) || null : null
)

// ── new-doc draft (autosave) — same behavior as the issue register form.
// Edit mode is not drafted: server data is the source of truth.
const docDraftKey = () =>
  createParentId.value ? `it-new-doc-draft:parent:${createParentId.value}` : 'it-new-doc-draft'

function saveDraftNow() {
  try {
    localStorage.setItem(docDraftKey(), JSON.stringify({
      title: editTitle.value,
      summary: editSummary.value,
      body: editBody.value,
      spaceId: createSpaceId.value,
      visibility: editVisibility.value,
      teamIds: editTeamIds.value,
      tagsInput: editTagsInput.value,
    }))
  } catch { /* ignore quota */ }
}

function clearDraft() {
  try { localStorage.removeItem(docDraftKey()) } catch { /* ignore */ }
}

function restoreDraft() {
  try {
    const raw = localStorage.getItem(docDraftKey())
    if (!raw) return
    const saved = JSON.parse(raw)
    if (!saved || typeof saved !== 'object') return
    if (typeof saved.title === 'string') editTitle.value = saved.title
    if (typeof saved.summary === 'string') editSummary.value = saved.summary
    if (typeof saved.body === 'string') editBody.value = saved.body
    // Draft keys are not org-scoped — only restore a space that is still selectable.
    if (typeof saved.spaceId === 'string' && (saved.spaceId === 'org' || issueStore.projects.some((p) => p.id === saved.spaceId))) {
      createSpaceId.value = saved.spaceId
    }
    if (saved.visibility === 'org' || saved.visibility === 'team' || saved.visibility === 'private') editVisibility.value = saved.visibility
    if (Array.isArray(saved.teamIds)) editTeamIds.value = saved.teamIds.filter((v: unknown) => typeof v === 'string')
    if (typeof saved.tagsInput === 'string') editTagsInput.value = saved.tagsInput
  } catch { /* ignore */ }
}

// Debounced auto-save while the new-doc form is open; an empty form clears the draft.
let draftTimer: number | null = null
watch([editTitle, editSummary, editBody, createSpaceId, editVisibility, editTeamIds, editTagsInput], () => {
  if (!creating.value) return
  if (draftTimer !== null) window.clearTimeout(draftTimer)
  draftTimer = window.setTimeout(() => {
    if (!editTitle.value && !editSummary.value && !editBody.value && !editTagsInput.value.trim()) clearDraft()
    else saveDraftNow()
  }, 400)
})

// ── dirty tracking + leave guard (same dialog flow as the issue register form) ──
let editorBaseline = ''
function editorSnapshot() {
  return JSON.stringify({
    t: editTitle.value, sm: editSummary.value, b: editBody.value, s: createSpaceId.value,
    v: editVisibility.value, tm: editTeamIds.value, tg: editTagsInput.value,
    pf: pendingFiles.value.length, da: deletedAttachmentIds.value,
  })
}
const isEditorDirty = () => editorSnapshot() !== editorBaseline

// Returns true when it is ok to leave the editor (handles draft save/discard).
async function confirmEditorDiscard(): Promise<boolean> {
  if (!isEditorDirty()) return true
  if (creating.value) {
    const result = await dialog.confirm3({
      message: t('common.discardChanges'),
      danger: true,
      confirmLabel: t('common.discardConfirm'),
      cancelLabel: t('common.discardCancel'),
      extraLabel: t('common.saveDraft'),
    })
    if (result === 'cancel') return false
    if (result === 'extra') saveDraftNow()
    else clearDraft()
    return true
  }
  return dialog.confirm({
    message: t('common.discardChanges'),
    danger: true,
    confirmLabel: t('common.discardConfirm'),
    cancelLabel: t('common.discardCancel'),
  })
}

// Leaving the docs route (sidebar navigation etc.) gets the same guard.
onBeforeRouteLeave(async () => {
  if (!creating.value && !editMode.value) return true
  const ok = await confirmEditorDiscard()
  if (ok) {
    creating.value = false
    editMode.value = false
  }
  return ok
})

// ESC + modal-stack registration while the editor is open (popup and page alike).
// Opening the editor also refreshes the tag suggestion list.
const editorOpen = ref(false)
watch([creating, editMode], ([c, e]) => {
  editorOpen.value = c || e
  if (c || e) docStore.listTags().then((tags) => { allTags.value = tags }).catch(() => {})
}, { immediate: true })
useToggleModalDismiss(editorOpen, { onClose: () => { void cancelEdit() } })

const panelVisible = computed(() => !!docId.value || creating.value)
// Editing/creating always uses the expanded surface (the editor fills the height).
const panelMode = computed<'side' | 'page' | 'modal'>(() => {
  if (creating.value || editMode.value || expanded.value) return popupPreferred.value ? 'modal' : 'page'
  return 'side'
})
// The list stays visible next to the side preview and behind the popup.
const showList = computed(() => !panelVisible.value || panelMode.value !== 'page')
// A document taking over the whole phone screen — side preview is desktop-only.
const docFillsScreen = computed(() => isMobile.value && panelVisible.value && panelMode.value !== 'side')

function expandDoc() {
  if (!docId.value) return
  router.push(docsRoute({ spaceId: spaceId.value, docId: docId.value }))
}

function closeDoc() {
  router.push(docsRoute({ spaceId: spaceId.value }))
}

function onOverlayClick() {
  // Popup overlay click: editing goes through the dirty guard, viewing just closes.
  if (creating.value || editMode.value) {
    void cancelEdit()
    return
  }
  closeDoc()
}

// ── side panel width (drag resize, same limits as the issue list) ──
// Bounded against the container (.page-layout) width so the list always keeps at least
// MIN_LIST_WIDTH.
const PANEL_WIDTH_KEY = 'docs-panel-width'
const panelWidth = ref(Number(localStorage.getItem(PANEL_WIDTH_KEY)) || 420)
const MIN_LIST_WIDTH = 320
let _resizeStartX = 0
let _resizeStartW = 0

function panelMaxWidth() {
  const wrap = document.querySelector('.page-layout') as HTMLElement | null
  const wrapW = wrap?.clientWidth ?? window.innerWidth
  return Math.max(280, wrapW - MIN_LIST_WIDTH - 16) // 16px = resizer
}

function startPanelResize(e: MouseEvent) {
  _resizeStartX = e.clientX
  _resizeStartW = panelWidth.value
  document.body.style.userSelect = 'none'
  document.addEventListener('mousemove', onPanelResizeMove)
  document.addEventListener('mouseup', onPanelResizeUp)
}

function onPanelResizeMove(e: MouseEvent) {
  const delta = _resizeStartX - e.clientX
  panelWidth.value = Math.min(panelMaxWidth(), Math.max(280, _resizeStartW + delta))
}

function onPanelResizeUp() {
  document.body.style.userSelect = ''
  localStorage.setItem(PANEL_WIDTH_KEY, String(panelWidth.value))
  document.removeEventListener('mousemove', onPanelResizeMove)
  document.removeEventListener('mouseup', onPanelResizeUp)
}

// Keep an oversized stored width from crushing the list — clamp on window resize and when the side
// panel opens.
function clampPanelToList() {
  const max = panelMaxWidth()
  if (panelWidth.value > max) panelWidth.value = max
}
watch(
  () => panelVisible.value && panelMode.value === 'side',
  (open) => { if (open) nextTick(clampPanelToList) }
)
onMounted(() => window.addEventListener('resize', clampPanelToList))
onUnmounted(() => window.removeEventListener('resize', clampPanelToList))

// ── toolbar wrap detection — same as the issue list: once it wraps, toggle .toolbar-wrapped so the
// filter row takes the full width and the "new document" button right-aligns.
const toolbarRef = ref<HTMLElement | null>(null)
function checkToolbarWrap() {
  const el = toolbarRef.value
  if (!el) return
  const children = Array.from(el.children) as HTMLElement[]
  if (children.length < 2) return
  const firstTop = children[0]!.offsetTop
  const lastTop = children[children.length - 1]!.offsetTop
  el.classList.toggle('toolbar-wrapped', lastTop > firstTop)
}
let toolbarObserver: ResizeObserver | null = null
// The list (and its toolbar) is removed and re-added by v-if, so reattach on every ref change
// rather than once at mount.
watch(toolbarRef, (el) => {
  toolbarObserver?.disconnect()
  toolbarObserver = null
  if (el) {
    toolbarObserver = new ResizeObserver(checkToolbarWrap)
    toolbarObserver.observe(el)
    nextTick(checkToolbarWrap)
  }
})
// The header lays itself out (flex wrap), so the panel element is only needed as a ref for the
// width clamp on resize.
const docPanelRef = ref<HTMLElement | null>(null)

onUnmounted(() => {
  toolbarObserver?.disconnect()
  document.removeEventListener('mousemove', onPanelResizeMove)
  document.removeEventListener('mouseup', onPanelResizeUp)
  document.removeEventListener('mousemove', onTocResizeMove)
  document.removeEventListener('mouseup', onTocResizeUp)
})

function openProfile(userId?: string | null) {
  if (userId) router.push(`/profile/${userId}`)
}

// ── share link (doc code) ──
const shareCopied = ref(false)
const shareUrl = computed(() => {
  const code = currentDoc.value?.code
  if (!code) return ''
  const slug = orgStore.activeSlug
  return `${location.origin}${slug ? '/' + slug : ''}/docs/${code}`
})
// Same behavior as the issue view's copy-link button (2s "copied" feedback).
function copyShareLink() {
  if (!shareUrl.value) return
  navigator.clipboard.writeText(shareUrl.value).then(() => {
    shareCopied.value = true
    setTimeout(() => { shareCopied.value = false }, 2000)
  }).catch(() => { /* clipboard unavailable */ })
}

// ── tags ──
const tagInput = ref('')
async function addTag() {
  const tag = tagInput.value.trim()
  if (!tag || !currentDoc.value) return
  const next = [...new Set([...(currentDoc.value.tags || []), tag])]
  currentDoc.value = await docStore.updateDoc(spaceId.value, currentDoc.value.id, { tags: next })
  tagInput.value = ''
}

// Ignore Enter while an IME composition is in progress — otherwise a partial composition would be
// committed as its own tag.
function onTagKeydown(e: KeyboardEvent) {
  if (e.isComposing) return
  void addTag()
}
async function removeTag(tag: string) {
  if (!currentDoc.value) return
  const next = (currentDoc.value.tags || []).filter((t) => t !== tag)
  currentDoc.value = await docStore.updateDoc(spaceId.value, currentDoc.value.id, { tags: next })
}

// ── spaces ──
// 'all' lists every space the user can see; it is a listing mode, not a real space, so docs
// always open under their own spaceId.
const allSpaceMode = computed(() => spaceId.value === 'all')
// Spaces in the sidebar's current project scope (my projects vs. every project) — what the
// all-spaces list loads and what search results are narrowed to.
const scopedSpaceIds = computed(() => new Set(['org', ...issueStore.userProjects.map((p) => p.id)]))

// Header space picker. ProjectPicker's "all" slot ('') is the all-spaces list; the org space is an
// explicit entry above the projects.
const pickerSpaceId = computed({
  get: () => (allSpaceMode.value ? '' : spaceId.value),
  set: (id: string) => {
    const sid = id || 'all'
    if (sid === spaceId.value && !docId.value) return
    router.push(docsRoute({ spaceId: sid }))
  },
})
const spacePickerCounts = computed<Record<string, number>>(() => {
  const orgCount = docStore.spaceCounts['org'] ?? 0
  const out: Record<string, number> = { org: orgCount }
  let total = orgCount
  for (const p of issueStore.userProjects) {
    const n = docStore.spaceCounts[p.id] ?? 0
    out[p.id] = n
    total += n
  }
  out[''] = total
  return out
})

const spaceName = (sid: string) =>
  sid === 'all'
    ? t('views.docs.allSpaces')
    : sid === 'org'
      ? t('views.docs.orgSpace')
      : issueStore.projects.find((p) => p.id === sid)?.name || sid

// ── tree (rendered as indented rows in the main list) ──
const expandedIds = ref(new Set<string>())

const byParent = computed(() => {
  const map = new Map<string, Doc[]>()
  const ids = new Set(docStore.docs.map((d) => d.id))
  for (const d of docStore.docs) {
    // Docs whose parent is invisible to this viewer surface at root.
    const key = d.parentId && ids.has(d.parentId) ? d.parentId : ''
    if (!map.has(key)) map.set(key, [])
    map.get(key)!.push(d)
  }
  for (const arr of map.values()) {
    arr.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
  }
  return map
})

const hasChildren = (id: string) => (byParent.value.get(id)?.length ?? 0) > 0

const visibleNodes = computed(() => {
  const out: Array<{ doc: Doc; depth: number }> = []
  const walk = (parentKey: string, depth: number) => {
    for (const d of byParent.value.get(parentKey) || []) {
      out.push({ doc: d, depth })
      if (expandedIds.value.has(d.id)) walk(d.id, depth + 1)
    }
  }
  walk('', 0)
  return out
})

function toggleExpand(id: string) {
  const next = new Set(expandedIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expandedIds.value = next
}

function expandAll() {
  expandedIds.value = new Set(docStore.docs.map((d) => d.id))
}

// ── collapsible side rails on the full-page doc view (docs-nav / toc) ──
const navCollapsed = ref(localStorage.getItem('docs-nav-collapsed') === '1')
const tocCollapsed = ref(localStorage.getItem('docs-toc-collapsed') === '1')
function toggleNavRail() {
  navCollapsed.value = !navCollapsed.value
  localStorage.setItem('docs-nav-collapsed', navCollapsed.value ? '1' : '0')
}
function toggleTocRail() {
  tocCollapsed.value = !tocCollapsed.value
  localStorage.setItem('docs-toc-collapsed', tocCollapsed.value ? '1' : '0')
}

// ── drag & drop manual ordering (tree mode only) ──
// Dropping a row above or below another moves it to that sibling position (it can become a sibling
// under a different parent too). Dropping "below" an expanded row whose children are visible makes
// it that row's first child, as tree convention expects.
const dragId = ref('')
const dropTargetId = ref('')
const dropPos = ref<'before' | 'after' | 'inside'>('after')

function onRowDragStart(doc: Doc) {
  if (flatMode.value) return
  dragId.value = doc.id
}

function isDescendant(candidateId: string, ancestorId: string): boolean {
  let cur = docStore.docs.find((d) => d.id === candidateId)
  const seen = new Set<string>()
  while (cur?.parentId && !seen.has(cur.parentId)) {
    if (cur.parentId === ancestorId) return true
    seen.add(cur.id)
    cur = docStore.docs.find((d) => d.id === cur!.parentId)
  }
  return false
}

function onRowDragOver(e: DragEvent, doc: Doc) {
  if (flatMode.value || !dragId.value || dragId.value === doc.id) return
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
  // Top/bottom third = sibling before/after, middle third = drop INTO the row (re-parent).
  const y = e.clientY - rect.top
  dropPos.value = y < rect.height / 3 ? 'before' : y > (rect.height * 2) / 3 ? 'after' : 'inside'
  dropTargetId.value = doc.id
}

async function onRowDrop(target: Doc) {
  const id = dragId.value
  const pos = dropPos.value
  dragId.value = ''
  dropTargetId.value = ''
  if (flatMode.value || !id || id === target.id) return
  // Can't move a row into its own subtree (would create a cycle)
  if (isDescendant(target.id, id)) return
  const dragged = docStore.docs.find((d) => d.id === id)
  if (!dragged) return

  let parentKey: string
  let siblings: Doc[]
  if (pos === 'inside') {
    // Middle-third drop = become the row's last child (works on collapsed rows too).
    parentKey = target.id
    siblings = (byParent.value.get(parentKey) || []).filter((d) => d.id !== id)
    siblings.push(dragged)
    expandedIds.value = new Set([...expandedIds.value, target.id])
  } else if (pos === 'after' && expandedIds.value.has(target.id) && hasChildren(target.id)) {
    // Directly below an expanded parent = its first child
    parentKey = target.id
    siblings = (byParent.value.get(parentKey) || []).filter((d) => d.id !== id)
    siblings.unshift(dragged)
  } else {
    parentKey = target.parentId && docStore.docs.some((d) => d.id === target.parentId) ? target.parentId : ''
    siblings = (byParent.value.get(parentKey) || []).filter((d) => d.id !== id)
    const idx = siblings.findIndex((d) => d.id === target.id)
    if (idx < 0) return
    siblings.splice(pos === 'before' ? idx : idx + 1, 0, dragged)
  }
  await docStore.reorderDocs(
    spaceId.value,
    siblings.map((d, i) => ({ id: d.id, parentId: parentKey || null, order: i }))
  )
}

async function moveSibling(doc: Doc, dir: -1 | 1) {
  const key = doc.parentId && docStore.docs.some((d) => d.id === doc.parentId) ? doc.parentId : ''
  const siblings = [...(byParent.value.get(key) || [])]
  const idx = siblings.findIndex((d) => d.id === doc.id)
  const swap = idx + dir
  if (idx < 0 || swap < 0 || swap >= siblings.length) return
  ;[siblings[idx], siblings[swap]] = [siblings[swap]!, siblings[idx]!]
  await docStore.reorderDocs(
    spaceId.value,
    siblings.map((d, i) => ({ id: d.id, parentId: d.parentId || null, order: i }))
  )
}

// ── comments / reactions ──
const comments = ref<DocComment[]>([])
const reactions = ref<DocReactions>({ like: 0, dislike: 0, mine: null })
const commentInput = ref('')
const commentSubmitting = ref(false)
const commentTextarea = ref<HTMLTextAreaElement | null>(null)

// Render comment body — same pipeline as the issue side panel (markdown + @mention tags).
const renderMention = (text: string) => {
  const names = new Set(issueStore.assignees.map((a) => a.name))
  // 1) markdown → HTML. breaks:true keeps single newlines as <br> (chat-style comments).
  let html: string
  try {
    html = marked.parse(joinSplitTableRows(text || ''), { async: false, gfm: true, breaks: true }) as string
  } catch {
    html = (text || '').replace(/\n/g, '<br>')
  }
  // 2) external links from marked get a new tab + comment link class.
  html = html.replace(/<a\s+href="(https?:\/\/[^"]+)"/g, '<a class="cmt-link" target="_blank" rel="noopener" href="$1"')
  // 3) @username mentions — only after '>' or whitespace to avoid matching inside HTML attributes.
  html = html.replace(/(^|[\s>])@([^\s<@]+)/g, (m, prefix, name) => {
    if (names.has(name)) return `${prefix}<span class="mention-tag" data-mention="${name}">${name}</span>`
    return m
  })
  // 4) marked passes raw HTML through, so sanitize before v-html — after the mention substitution,
  //    which inserts trusted markup of its own.
  return sanitizeHtml(html)
}

const onMentionClick = (e: MouseEvent) => {
  const name = (e.target as HTMLElement).dataset?.mention
  if (!name) return
  openProfile(issueStore.assignees.find((a) => a.name === name)?.id)
}

// ── mention autocomplete (same behavior as the issue side panel) ──
const mentionOpen = ref(false)
const mentionQuery = ref('')
const mentionIdx = ref(0)
const mentionStart = ref(0)

const mentionPool = computed(() =>
  spaceId.value && spaceId.value !== 'org' && !allSpaceMode.value
    ? issueStore.getAssigneesForProject(spaceId.value)
    : issueStore.assignees.filter((a) => a.active !== false),
)
const mentionFiltered = computed(() => {
  const q = mentionQuery.value.toLowerCase()
  return mentionPool.value
    .filter((a) => a.name.toLowerCase().includes(q) || a.id.toLowerCase().includes(q))
    .slice(0, 8)
})

const autoResizeCommentTextarea = () => {
  const el = commentTextarea.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = Math.min(el.scrollHeight, 200) + 'px'
}

const onCommentTextareaInput = () => {
  autoResizeCommentTextarea()
  const el = commentTextarea.value
  if (!el) return
  const pos = el.selectionStart
  const text = commentInput.value.slice(0, pos)
  const match = text.match(/@([^\s]*)$/)
  if (match) {
    mentionOpen.value = true
    mentionQuery.value = match[1]!
    mentionStart.value = pos - match[0].length
    mentionIdx.value = 0
  } else {
    mentionOpen.value = false
  }
}

const selectMention = (assignee: { name: string }) => {
  const before = commentInput.value.slice(0, mentionStart.value)
  const after = commentInput.value.slice(commentTextarea.value?.selectionStart ?? mentionStart.value)
  commentInput.value = `${before}@${assignee.name} ${after}`
  mentionOpen.value = false
  nextTick(() => {
    const cursor = mentionStart.value + assignee.name.length + 2
    commentTextarea.value?.setSelectionRange(cursor, cursor)
    commentTextarea.value?.focus()
    autoResizeCommentTextarea()
  })
}

const onCommentKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !mentionOpen.value) {
    e.preventDefault()
    if (commentInput.value.trim()) submitComment()
    return
  }
  if (!mentionOpen.value) return
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    mentionIdx.value = Math.min(mentionIdx.value + 1, mentionFiltered.value.length - 1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    mentionIdx.value = Math.max(mentionIdx.value - 1, 0)
  } else if (e.key === 'Enter' && mentionFiltered.value.length) {
    e.preventDefault()
    selectMention(mentionFiltered.value[mentionIdx.value]!)
  } else if (e.key === 'Escape') {
    e.stopPropagation()
    mentionOpen.value = false
  }
}

// ── comment & doc attachments (upload / preview / download) ──
const commentFiles = ref<File[]>([])
const commentThumbs = ref<Record<string, string>>({})
const docThumbs = ref<Record<string, string>>({})
const lightboxSrc = ref('')
const lightboxName = ref('')
const lightboxType = ref('')
const closeLightbox = () => { lightboxSrc.value = '' }

// Shared size/count check for the picker and drag-and-drop.
const addCommentFiles = (list: Ref<File[]>, files: File[], extraCount = 0) => {
  if (!files.length) return
  if (files.some((f) => f.size > maxFileBytes.value)) { dialog.alert({ message: t('views.issueDetailModal.attachmentTooLarge', { mb: maxFileMb.value }) }); return }
  if (list.value.length + extraCount + files.length > 10) { dialog.alert({ message: t('views.issueDetailModal.attachmentTooMany') }); return }
  list.value.push(...files)
}
const onCommentFiles = (e: Event) => {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  addCommentFiles(commentFiles, files)
}
const onCommentDrop = (files: File[]) => addCommentFiles(commentFiles, files)

// pasted screenshots become attachments (same behavior as issue comments)
const handleCommentImagePaste = (event: ClipboardEvent, list: Ref<File[]>, extraCount = 0) => {
  const items = event.clipboardData?.items
  if (!items) return
  const images: File[] = []
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    if (it.kind === 'file' && it.type.startsWith('image/')) {
      const f = it.getAsFile()
      if (!f) continue
      const ext = (f.type.split('/')[1] || 'png').split(';')[0] || 'png'
      const hasUsefulName = f.name && f.name !== 'image.png' && !/^image\.\w+$/i.test(f.name)
      const named = hasUsefulName ? f : new File([f], `pasted-${Date.now()}-${i}.${ext}`, { type: f.type })
      images.push(named)
    }
  }
  if (!images.length) return
  event.preventDefault()
  if (images.some((f) => f.size > maxFileBytes.value)) { dialog.alert({ message: t('views.issueDetailModal.attachmentTooLarge', { mb: maxFileMb.value }) }); return }
  if (list.value.length + extraCount + images.length > 10) { dialog.alert({ message: t('views.issueDetailModal.attachmentTooMany') }); return }
  list.value.push(...images)
}
const onCommentPaste = (e: ClipboardEvent) => handleCommentImagePaste(e, commentFiles)
const onEditCommentPaste = (e: ClipboardEvent) => handleCommentImagePaste(e, editingCommentNewFiles, editingCommentAttachments.value.length)
const onEditCommentDrop = (files: File[]) => addCommentFiles(editingCommentNewFiles, files, editingCommentAttachments.value.length)

const loadCommentThumbs = async () => {
  const doc = currentDoc.value
  if (!doc) return
  for (const c of comments.value) {
    for (const att of c.attachments || []) {
      if (isImage(att.contentType) && !commentThumbs.value[att.id]) {
        try { commentThumbs.value[att.id] = await docStore.getCommentAttachmentUrl(spaceId.value, doc.id, c.id, att.id) } catch { /* ignore */ }
      }
    }
  }
}
const loadDocThumbs = async () => {
  const doc = currentDoc.value
  if (!doc) return
  for (const att of doc.attachments || []) {
    if (isImage(att.contentType) && !docThumbs.value[att.id]) {
      try { docThumbs.value[att.id] = await docStore.getDocAttachmentUrl(spaceId.value, doc.id, att.id) } catch { /* ignore */ }
    }
  }
}
watch(() => comments.value.length, loadCommentThumbs)

const openDocAttachment = async (att: DocAttachment) => {
  if (!currentDoc.value) return
  try {
    lightboxSrc.value = await docStore.getDocAttachmentUrl(spaceId.value, currentDoc.value.id, att.id)
    lightboxName.value = att.fileName
    lightboxType.value = att.contentType
  } catch { /* ignore */ }
}
const openCommentAttachment = async (commentId: string, att: DocAttachment) => {
  if (!currentDoc.value) return
  try {
    lightboxSrc.value = await docStore.getCommentAttachmentUrl(spaceId.value, currentDoc.value.id, commentId, att.id)
    lightboxName.value = att.fileName
    lightboxType.value = att.contentType
  } catch { /* ignore */ }
}

const removeCommentAttachment = async (c: DocComment, attachmentId: string) => {
  if (!currentDoc.value) return
  if (!(await dialog.confirm({ message: t('views.issueListView.alerts.attachmentDeleteConfirm'), danger: true }))) return
  const next = (c.attachments || []).filter((a) => a.id !== attachmentId)
  const updated = await docStore.updateComment(spaceId.value, currentDoc.value.id, c.id, c.body || '', next)
  comments.value = comments.value.map((x) => (x.id === c.id ? updated : x))
}

function canDeleteComment(c: DocComment) {
  return authStore.isAdmin || (!!c.authorId && c.authorId === authStore.currentUser?.userId)
}

// Only the author can edit (same rule as issue comments)
function canEditComment(c: DocComment) {
  return !!c.authorId && c.authorId === authStore.currentUser?.userId
}

const editingCommentId = ref('')
const editingCommentText = ref('')
const editCommentSaving = ref(false)
const editingCommentAttachments = ref<DocAttachment[]>([])
const editingCommentNewFiles = ref<File[]>([])

const removeEditingAttachment = (attachmentId: string) => {
  editingCommentAttachments.value = editingCommentAttachments.value.filter((a) => a.id !== attachmentId)
}

function startEditComment(c: DocComment) {
  editingCommentId.value = c.id
  editingCommentText.value = c.body
  editingCommentAttachments.value = [...(c.attachments || [])]
  editingCommentNewFiles.value = []
}

function cancelEditComment() {
  editingCommentId.value = ''
  editingCommentText.value = ''
  editingCommentAttachments.value = []
  editingCommentNewFiles.value = []
}

async function saveEditComment(c: DocComment) {
  const body = editingCommentText.value.trim()
  if (!body && !editingCommentAttachments.value.length && !editingCommentNewFiles.value.length) return
  if (editCommentSaving.value || !currentDoc.value) return
  editCommentSaving.value = true
  try {
    let merged = editingCommentAttachments.value
    if (editingCommentNewFiles.value.length) {
      const uploaded = await docStore.uploadCommentAttachments(spaceId.value, currentDoc.value.id, c.id, editingCommentNewFiles.value)
      merged = [...merged, ...uploaded]
    }
    const updated = await docStore.updateComment(spaceId.value, currentDoc.value.id, c.id, body, merged)
    comments.value = comments.value.map((x) => (x.id === c.id ? updated : x))
    loadCommentThumbs()
    cancelEditComment()
  } finally {
    editCommentSaving.value = false
  }
}

async function submitComment() {
  const body = commentInput.value.trim()
  if ((!body && !commentFiles.value.length) || !currentDoc.value || commentSubmitting.value) return
  commentSubmitting.value = true
  try {
    // Client-generated id so attachments can be presigned before the comment exists.
    const commentId = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `c-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    let attachments: DocAttachment[] = []
    if (commentFiles.value.length) {
      attachments = await docStore.uploadCommentAttachments(spaceId.value, currentDoc.value.id, commentId, commentFiles.value)
    }
    const c = await docStore.addComment(spaceId.value, currentDoc.value.id, body, { id: commentId, attachments })
    comments.value = [...comments.value, c]
    commentInput.value = ''
    commentFiles.value = []
    loadCommentThumbs()
  } finally {
    commentSubmitting.value = false
  }
}

async function removeComment(c: DocComment) {
  if (!currentDoc.value) return
  const ok = await dialog.confirm({ message: t('views.docs.commentDeleteConfirm'), danger: true })
  if (!ok) return
  await docStore.deleteComment(spaceId.value, currentDoc.value.id, c.id)
  comments.value = comments.value.filter((v) => v.id !== c.id)
}

// Toggle: clicking the active reaction cancels it.
async function react(value: 'like' | 'dislike') {
  if (!currentDoc.value) return
  const next = reactions.value.mine === value ? null : value
  try {
    reactions.value = await docStore.setReaction(spaceId.value, currentDoc.value.id, next)
  } catch { /* surfaced by the api client */ }
}

// ── breadcrumb (space / ancestors / current) ──
const breadcrumbs = computed(() => {
  const out: Doc[] = []
  let cur: Doc | undefined | null = currentDoc.value
  const seen = new Set<string>()
  while (cur?.parentId && !seen.has(cur.parentId)) {
    seen.add(cur.parentId)
    const parent = docStore.docs.find((d) => d.id === cur!.parentId)
    if (!parent) break
    out.unshift(parent)
    cur = parent
  }
  return out
})

// ── doc open / edit ──
async function loadCurrentDoc() {
  if (!docId.value) {
    currentDoc.value = null
    comments.value = []
    versions.value = []
    reactions.value = { like: 0, dislike: 0, mine: null }
    mobileTab.value = 'comments'
    return
  }
  docLoading.value = true
  try {
    currentDoc.value = await docStore.getDoc(spaceId.value, docId.value)
    editMode.value = false
    showVersions.value = false
    selectedVersion.value = null
    mobileTab.value = 'comments'
    backlinks.value = await docStore.listBacklinks(spaceId.value, docId.value).catch(() => [])
    comments.value = await docStore.listComments(spaceId.value, docId.value).catch(() => [])
    reactions.value = await docStore
      .getReactions(spaceId.value, docId.value)
      .catch(() => ({ like: 0, dislike: 0, mine: null as DocReactions['mine'] }))
    // The version list is always visible in the right rail / mobile tab, so load it with the doc
    versionsLoading.value = true
    versions.value = await docStore.listVersions(spaceId.value, docId.value).catch(() => [])
    versionsLoading.value = false
    commentInput.value = ''
    commentFiles.value = []
    commentThumbs.value = {}
    docThumbs.value = {}
    loadCommentThumbs()
    loadDocThumbs()
    cancelEditComment()
  } catch {
    currentDoc.value = null
  } finally {
    docLoading.value = false
  }
}

function openDoc(doc: Doc) {
  // Second click on the already-open row expands the side preview.
  if (doc.id === docId.value) {
    expandDoc()
    return
  }
  // In the all-spaces list a row belongs to its own space, not to the listing mode.
  const sid = doc.spaceId || spaceId.value
  // Mobile: open the document directly, skipping the side preview
  if (isMobile.value) {
    router.push(docsRoute({ spaceId: sid, docId: doc.id }))
    return
  }
  router.push(docsRoute({ spaceId: sid, docId: doc.id }, { query: { view: 'side' } }))
}

function startEdit() {
  if (!currentDoc.value) return
  editTitle.value = currentDoc.value.title === t('views.docs.untitled') ? '' : currentDoc.value.title
  editSummary.value = currentDoc.value.summary || ''
  editBody.value =
    currentDoc.value.bodyFormat === 'markdown'
      ? sanitizeHtml(markdownToHtml(currentDoc.value.bodyHtml || ''))
      : currentDoc.value.bodyHtml || ''
  createSpaceId.value = spaceId.value
  editVisibility.value = currentDoc.value.visibility || 'org'
  editTeamIds.value = [...currentTeamIds.value]
  editTagsInput.value = (currentDoc.value.tags || []).join(', ')
  resetEditorAttachments()
  loadEditorThumbs()
  editorBaseline = editorSnapshot()
  editMode.value = true
}

// Cancel/ESC/overlay all run the dirty guard (with draft autosave for new docs).
async function cancelEdit() {
  if (!(await confirmEditorDiscard())) return
  resetEditorAttachments()
  creating.value = false
  editMode.value = false
}

async function saveDoc() {
  const tags = [...new Set(parseEditTags().filter(Boolean))]
  // Team visibility without a team falls back to org (the server rejects empty teams).
  const vis = editVisibility.value === 'team' && !editTeamIds.value.length ? 'org' : editVisibility.value
  saving.value = true
  try {
    if (creating.value) {
      const doc = await docStore.createDoc({
        spaceId: createSpaceId.value,
        title: editTitle.value.trim() || t('views.docs.untitled'),
        summary: editSummary.value.trim(),
        bodyHtml: editBody.value,
        bodyFormat: 'html',
        parentId: createParentId.value || undefined,
        visibility: vis,
        teamIds: vis === 'team' ? editTeamIds.value : undefined,
        tags,
      })
      if (createParentId.value) expandedIds.value = new Set([...expandedIds.value, createParentId.value])
      // files upload after creation (the doc id is needed for the S3 key)
      if (pendingFiles.value.length) {
        try {
          await docStore.uploadDocAttachments(doc.spaceId, doc.id, pendingFiles.value)
        } catch {
          dialog.alert({ message: t('views.issueRegisterModal.errors.uploadFailedNew') })
        }
      }
      resetEditorAttachments()
      clearDraft()
      creating.value = false
      await router.push(docsRoute({ spaceId: doc.spaceId, docId: doc.id }))
      return
    }
    if (!currentDoc.value) return
    const updates: Partial<Doc> = {
      title: editTitle.value.trim() || t('views.docs.untitled'),
      summary: editSummary.value.trim(),
      bodyHtml: editBody.value,
      bodyFormat: 'html', // RichEditor persists HTML regardless of the original format
      tags,
    }
    // Visibility changes are creator/manager only (server-enforced) — send only when allowed.
    if (canManage.value) {
      updates.visibility = vis
      updates.teamIds = vis === 'team' ? editTeamIds.value : []
    }
    currentDoc.value = await docStore.updateDoc(spaceId.value, currentDoc.value.id, updates)
    // attachment deletions + new uploads, then refresh to pick up the final list
    for (const id of deletedAttachmentIds.value) {
      await docStore.deleteDocAttachment(spaceId.value, currentDoc.value.id, id).catch(() => {})
    }
    if (pendingFiles.value.length) {
      try {
        await docStore.uploadDocAttachments(spaceId.value, currentDoc.value.id, pendingFiles.value)
      } catch {
        dialog.alert({ message: t('views.issueRegisterModal.errors.uploadFailedEdit') })
      }
    }
    if (deletedAttachmentIds.value.length || pendingFiles.value.length) {
      const fresh = await docStore.getDoc(spaceId.value, currentDoc.value.id).catch(() => null)
      if (fresh) currentDoc.value = fresh
      docThumbs.value = {}
      loadDocThumbs()
    }
    resetEditorAttachments()
    // Space changed in the picker → move the doc (+subtree) and follow it there.
    if (createSpaceId.value && createSpaceId.value !== spaceId.value) {
      const moved = await docStore.moveDoc(spaceId.value, currentDoc.value.id, createSpaceId.value)
      editMode.value = false
      await router.push(docsRoute({ spaceId: moved.spaceId, docId: moved.id }))
      return
    }
    editMode.value = false
    backlinks.value = await docStore.listBacklinks(spaceId.value, currentDoc.value.id).catch(() => [])
  } finally {
    saving.value = false
  }
}

async function deleteDoc() {
  if (!currentDoc.value) return
  const okDel = await dialog.confirm({ message: t('views.docs.deleteConfirm'), danger: true })
  if (!okDel) return
  await docStore.deleteDoc(spaceId.value, currentDoc.value.id)
  router.push(docsRoute({ spaceId: spaceId.value }))
}

// Anonymous (public project) visitors browse docs read-only: every authoring affordance is hidden
// and the endpoints behind them have no anonymous counterpart anyway.
const readOnly = computed(() => issueStore.readOnly)

// Moving documents in and out is for those who can move projects: masters and leaders.
const canTransfer = computed(() => !readOnly.value && (authStore.isMaster || authStore.isLeader))
const exportOpen = ref(false)
const importOpen = ref(false)
const exportRoot = ref<{ id: string; title: string } | null>(null)
async function onDocsImported(importedSpace: string) {
  importOpen.value = false
  await dialog.alert({ message: t('views.docTransfer.importedDone') })
  void router.push({ name: 'docs', params: { orgSlug: route.params.orgSlug, spaceId: importedSpace } })
}

const canManage = computed(() => {
  if (readOnly.value) return false
  if (!currentDoc.value) return false
  if (authStore.isAdmin) return true
  return currentDoc.value.createdBy === authStore.currentUser?.userId
})

// Multiple teams may be granted view access (visibility=team → teamIds[]).
const currentTeamIds = computed(() => {
  const doc = currentDoc.value
  if (!doc) return []
  if (doc.teamIds?.length) return doc.teamIds
  return doc.teamId ? [doc.teamId] : []
})

// Read-only visibility display for the view screen (editing lives in the form).
const visibilityLabel = computed(() => {
  const vis = currentDoc.value?.visibility || 'org'
  if (vis === 'team') return t('views.docs.visibilityTeam')
  if (vis === 'private') return t('views.docs.visibilityPrivate')
  return t('views.docs.visibilityOrg')
})

const visibleTeamNames = computed(() =>
  currentTeamIds.value
    .map((id) => issueStore.teams.find((tm) => tm.id === id)?.name)
    .filter(Boolean)
    .join(', ')
)

// ── rendering / TOC ──
function renderBody(doc: { bodyHtml?: string; bodyFormat?: string } | null): string {
  if (!doc?.bodyHtml) return ''
  return doc.bodyFormat === 'markdown'
    ? sanitizeHtml(linkIssueCodes(markdownToHtml(doc.bodyHtml)))
    : renderMarkup(doc.bodyHtml)
}

const rendered = computed(() => {
  const html = renderBody(currentDoc.value)
  const toc: Array<{ id: string; level: number; text: string }> = []
  let i = 0
  const withIds = html.replace(/<h([1-3])([^>]*)>([\s\S]*?)<\/h\1>/gi, (_m, lvl, attrs, inner) => {
    const id = `doc-h-${i++}`
    toc.push({ id, level: Number(lvl), text: String(inner).replace(/<[^>]*>/g, '').trim() })
    return `<h${lvl}${attrs} id="${id}">${inner}</h${lvl}>`
  })
  return { html: withIds, toc }
})

function scrollToHeading(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

const fmtDate = (iso?: string) => (iso ? new Date(iso).toLocaleString() : '—')
const fmtDateShort = (iso?: string) => (iso ? new Date(iso).toLocaleDateString() : '—')
// Relative time for comments — same rules as IssueDetailModal.formatRelative
const formatRelative = (ts: string) => {
  const diff = Math.floor((Date.now() - new Date(ts).getTime()) / 1000)
  if (diff < 60) return t('time.justNow')
  if (diff < 3600) return t('time.minutesAgo', { n: Math.floor(diff / 60) })
  if (diff < 86400) return t('time.hoursAgo', { n: Math.floor(diff / 3600) })
  if (diff < 604800) return t('time.daysAgo', { n: Math.floor(diff / 86400) })
  return formatDate(ts, { year: 'numeric', month: 'short', day: 'numeric' })
}

// ── versions ──
const showVersions = ref(false)
const versions = ref<DocVersion[]>([])
const versionsLoading = ref(false)
const selectedVersion = ref<DocVersion | null>(null)
const versionMode = ref<'view' | 'diff'>('view')

// The version list already arrived with the document (loadCurrentDoc), so this only toggles display.
function toggleVersions() {
  showVersions.value = !showVersions.value
  selectedVersion.value = null
}

// ── mobile bottom tabs (same pattern as the issue view's comments/history tabs) ──
const mobileTab = ref<'comments' | 'versions'>('comments')

// ── right rail (toc + versions) drag resize — same UX as the issue view's right info panel ──
const tocWidth = ref(Number(localStorage.getItem('docs-toc-width')) || 200)
let _tocStartX = 0
let _tocStartW = 0
function startTocResize(e: MouseEvent) {
  _tocStartX = e.clientX
  _tocStartW = tocWidth.value
  document.body.style.userSelect = 'none'
  document.addEventListener('mousemove', onTocResizeMove)
  document.addEventListener('mouseup', onTocResizeUp)
}
function onTocResizeMove(e: MouseEvent) {
  tocWidth.value = Math.min(420, Math.max(160, _tocStartW + (_tocStartX - e.clientX)))
}
function onTocResizeUp() {
  document.body.style.userSelect = ''
  localStorage.setItem('docs-toc-width', String(tocWidth.value))
  document.removeEventListener('mousemove', onTocResizeMove)
  document.removeEventListener('mouseup', onTocResizeUp)
}

async function openVersion(ts: string) {
  if (!currentDoc.value) return
  selectedVersion.value = await docStore.getVersion(spaceId.value, currentDoc.value.id, ts)
  versionMode.value = 'view'
}

const renderedVersionHtml = computed(() => renderBody(selectedVersion.value))

async function restoreVersion() {
  if (!currentDoc.value || !selectedVersion.value) return
  const okRestore = await dialog.confirm({ message: t('views.docs.restoreConfirm') })
  if (!okRestore) return
  currentDoc.value = await docStore.restoreVersion(spaceId.value, currentDoc.value.id, selectedVersion.value.ts)
  showVersions.value = false
  selectedVersion.value = null
}

// ── diff (line-based LCS) ──
function htmlToLines(html: string): string[] {
  return String(html || '')
    .replace(/<\/(p|div|li|h[1-6]|tr|blockquote|pre)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
}

const diffResult = computed(() => {
  if (!selectedVersion.value || !currentDoc.value) return []
  const a = htmlToLines(selectedVersion.value.bodyHtml || '') // old
  const b = htmlToLines(currentDoc.value.bodyHtml || '') // current
  // LCS DP; docs are page-sized so O(n·m) is fine.
  const n = a.length
  const m = b.length
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
    }
  }
  const out: Array<{ type: 'same' | 'add' | 'del'; text: string }> = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ type: 'same', text: a[i]! })
      i++; j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ type: 'del', text: a[i]! })
      i++
    } else {
      out.push({ type: 'add', text: b[j]! })
      j++
    }
  }
  while (i < n) out.push({ type: 'del', text: a[i++]! })
  while (j < m) out.push({ type: 'add', text: b[j++]! })
  return out
})

// ── search ──
const searchKeyword = ref('')
const searchResults = ref<Doc[]>([])
const searching = ref(false)
let searchTimer: ReturnType<typeof setTimeout> | undefined

function onSearchInput() {
  if (searchTimer) clearTimeout(searchTimer)
  const kw = searchKeyword.value.trim()
  if (!kw) {
    searchResults.value = []
    return
  }
  searchTimer = setTimeout(async () => {
    searching.value = true
    try {
      searchResults.value = await docStore.searchDocs(kw)
    } finally {
      searching.value = false
    }
  }, 300)
}

function openSearchResult(r: Doc) {
  searchKeyword.value = ''
  searchResults.value = []
  const query = isMobile.value ? undefined : { view: 'side' }
  router.push(docsRoute({ spaceId: r.spaceId, docId: r.id }, { query }))
}

// Immediate search (Enter / magnifier button) — skips the input debounce.
/** Enter that accepts a 한글 composition would search for the word without its last syllable
 *  (RLY-5-67) — `v-model` has not synced it yet. The same guard `onTagKeydown` already uses. */
function onSearchEnter(e: KeyboardEvent) {
  if (e.isComposing) return
  void runSearchNow()
}

async function runSearchNow() {
  if (searchTimer) clearTimeout(searchTimer)
  const kw = searchKeyword.value.trim()
  if (!kw) {
    searchResults.value = []
    return
  }
  searching.value = true
  try {
    searchResults.value = await docStore.searchDocs(kw)
  } finally {
    searching.value = false
  }
}

const searchActive = computed(() => !!searchKeyword.value.trim())

// ── list filters (visibility chips + tag filter, like the issue list) ──
const VIS_CHIPS = [
  { key: 'org', labelKey: 'views.docs.filterVisOrg' },
  { key: 'team', labelKey: 'views.docs.filterVisTeam' },
  { key: 'private', labelKey: 'views.docs.filterVisPrivate' },
] as const

const visFilter = ref(new Set<string>())
function toggleVisChip(key: string) {
  const next = new Set(visFilter.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  visFilter.value = next
}

const filterTags = ref<string[]>([])
const tagFilterOptions = computed(() => allTags.value.map((v) => ({ value: v, label: v })))

const hasActiveFilters = computed(
  () => !!searchKeyword.value.trim() || visFilter.value.size > 0 || filterTags.value.length > 0 || !!sortKey.value
)

function resetFilters() {
  searchKeyword.value = ''
  searchResults.value = []
  visFilter.value = new Set()
  filterTags.value = []
  sortKey.value = ''
  page.value = 1
}

// ── sorting — any sort/filter flattens the tree (hierarchy order is meaningless then) ──
const sortKey = ref<'' | 'code' | 'title' | 'updated'>('')
const sortDir = ref<'asc' | 'desc'>('asc')
function toggleSort(key: 'code' | 'title' | 'updated') {
  if (sortKey.value === key) sortDir.value = sortDir.value === 'asc' ? 'desc' : 'asc'
  else {
    sortKey.value = key
    sortDir.value = 'asc'
  }
}

const flatMode = computed(
  () => allSpaceMode.value || searchActive.value || visFilter.value.size > 0 || filterTags.value.length > 0 || !!sortKey.value
)

// Main list rows: doc tree by default; search/filter/sort switch to a flat list.
const displayRows = computed(() => {
  if (!flatMode.value) return visibleNodes.value
  // Search runs across every space, so scope it the same way the list is scoped — otherwise the
  // header count and the rows ignore the sidebar's my-projects/all-projects toggle.
  let docs = searchActive.value
    ? searchResults.value.filter((d) => scopedSpaceIds.value.has(d.spaceId))
    : [...docStore.docs]
  if (visFilter.value.size) docs = docs.filter((d) => visFilter.value.has(d.visibility || 'org'))
  if (filterTags.value.length) docs = docs.filter((d) => filterTags.value.some((tg) => (d.tags || []).includes(tg)))
  if (sortKey.value) {
    const dir = sortDir.value === 'asc' ? 1 : -1
    const key = sortKey.value
    docs.sort((a, b) => {
      if (key === 'code') return dir * String(a.code || '').localeCompare(String(b.code || ''), undefined, { numeric: true })
      if (key === 'title') return dir * String(a.title || '').localeCompare(String(b.title || ''))
      return dir * String(a.updatedAt || '').localeCompare(String(b.updatedAt || ''))
    })
  } else if (!searchActive.value) {
    docs.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
  }
  return docs.map((doc) => ({ doc, depth: 0 }))
})

// ── CSV export — current filtered/sorted rows (same button spot as the issue list) ──
const exporting = ref(false)
function exportCsv() {
  if (exporting.value) return
  exporting.value = true
  try {
    const visLabelOf = (v?: string) =>
      v === 'team' ? t('views.docs.visibilityTeam') : v === 'private' ? t('views.docs.visibilityPrivate') : t('views.docs.visibilityOrg')
    const headers = [
      t('views.docs.colCode'), t('views.docs.colTitle'), t('views.docs.colSummary'),
      t('views.docs.spaces'), t('views.docs.visibility'), t('views.docs.colTags'),
      t('views.docs.colAuthor'), t('views.issueRegisterModal.label.createdAt'), t('views.docs.colUpdated'),
    ]
    const rows = displayRows.value.map(({ doc }) => [
      doc.code || '', doc.title || '', doc.summary || '',
      spaceName(doc.spaceId), visLabelOf(doc.visibility), (doc.tags || []).join(', '),
      doc.createdByName || '', toLocalTimestamp(doc.createdAt || null), toLocalTimestamp(doc.updatedAt || null),
    ])
    downloadCsv(`docs-${spaceId.value}-${new Date().toISOString().slice(0, 10)}.csv`, headers, rows)
  } finally {
    exporting.value = false
  }
}

// ── pagination (same shape as the issue list panel-foot) ──
const page = ref(1)
const perPage = ref(20)
const displayTotal = computed(() => displayRows.value.length)
const totalPages = computed(() => Math.max(1, Math.ceil(displayTotal.value / perPage.value)))
const pagedRows = computed(() => displayRows.value.slice((page.value - 1) * perPage.value, page.value * perPage.value))
watch([displayTotal, perPage], () => {
  if (page.value > totalPages.value) page.value = totalPages.value
})
watch([searchActive, visFilter, filterTags, sortKey, () => spaceId.value], () => {
  page.value = 1
})

const pageNumbers = computed((): (number | string)[] => {
  const tp = totalPages.value
  const cp = page.value
  if (tp <= 7) return Array.from({ length: tp }, (_, i) => i + 1)
  const r: (number | string)[] = [1]
  if (cp > 3) r.push('...')
  for (let i = Math.max(2, cp - 1); i <= Math.min(tp - 1, cp + 1); i++) r.push(i)
  if (cp < tp - 2) r.push('...')
  r.push(tp)
  return r
})

// Code click opens the doc directly in the expanded view (like issue code links).
function openDocExpanded(doc: Doc) {
  if (searchActive.value) {
    searchKeyword.value = ''
    searchResults.value = []
  }
  router.push(docsRoute({ spaceId: doc.spaceId || spaceId.value, docId: doc.id }))
}

// ── route sync ──
// Share links put a doc code (e.g. DEV-1) in the spaceId slot: /docs/DEV-1.
// Space ids are uuids or 'org', so the <letters><dash><digits> shape is unambiguous.
const DOC_CODE_RE = /^[A-Za-z][A-Za-z0-9]*-\d+$/

async function syncFromRoute() {
  if (route.name !== 'docs' && route.name !== 'public-docs') return
  const rawSid = typeof route.params.spaceId === 'string' ? route.params.spaceId : ''
  if (rawSid && !route.params.docId && DOC_CODE_RE.test(rawSid)) {
    try {
      const doc = await docStore.getDocByCode(rawSid)
      router.replace(docsRoute({ spaceId: doc.spaceId, docId: doc.id }))
    } catch {
      router.replace(docsRoute())
    }
    return
  }
  // Docs open on the all-spaces list; a space is only pinned when the URL names one.
  const sid = rawSid || 'all'
  if (sid !== spaceId.value || docStore.currentSpaceId !== sid) {
    spaceId.value = sid
    await loadSpaceDocs(sid)
    expandAll()
  }
  await loadCurrentDoc()
}

// The all-spaces list follows the sidebar's my-projects/all-projects scope, so it reloads when
// that scope changes (userProjects is what the scope actually selects).
function loadSpaceDocs(sid: string) {
  return docStore.loadDocs(sid, sid === 'all' ? { spaceIds: [...scopedSpaceIds.value] } : undefined)
}
watch(
  () => (allSpaceMode.value ? issueStore.userProjects.map((p) => p.id).join(',') : ''),
  (ids, prev) => {
    if (!allSpaceMode.value || ids === prev) return
    loadSpaceDocs('all')
  }
)

watch(() => [route.params.spaceId, route.params.docId], syncFromRoute)
onMounted(syncFromRoute)
// Tag filter options (also refreshed whenever the editor opens).
onMounted(() => {
  docStore.listTags().then((tags) => { allTags.value = tags }).catch(() => {})
})

// Sidebar "d " search hands off via ?q= — run it through the doc search box.
watch(
  () => route.query.q,
  (q) => {
    if ((route.name !== 'docs' && route.name !== 'public-docs') || typeof q !== 'string' || !q) return
    searchKeyword.value = q
    onSearchInput()
  },
  { immediate: true }
)
</script>

<style scoped lang="scss">
/* The shell (layout, toolbar, pager, detail panel, header buttons) is shared via the global
   .it-shell (main.scss) — only the docs-specific delta lives here. */

/* Active colors for the visibility chips (a docs-only variant of the shell's cat-chip) */
.cat-chip.vis-org.active { color: var(--primary-600); font-weight: 600; }
.cat-chip.vis-team.active { color: var(--success-dark); font-weight: 600; }
.cat-chip.vis-private.active { color: var(--neutral-700); font-weight: 600; }

/* ── GitHub-Docs-like stacked list rows (title + summary + meta) ── */
.gh-list-head {
  display: flex;
  align-items: center;
  justify-content: flex-end; /* the sort buttons are right-aligned */
  gap: var(--space-2);
  padding: 6px var(--space-3);
  position: sticky;
  top: 0;
  z-index: 10;
  background: var(--neutral-0);
  border-bottom: 1px solid var(--neutral-100);
}

.gh-sort {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  border: none;
  background: none;
  font: inherit;
  font-size: var(--text-xs);
  color: var(--neutral-500);
  cursor: pointer;
  padding: 2px 6px;
  border-radius: var(--radius-sm);

  &:hover { color: var(--neutral-700); background: var(--neutral-50); }
  &.active { color: var(--primary-600); font-weight: 600; }
}

.gh-row {
  padding: 14px 18px;
  border-bottom: 1px solid var(--neutral-100);
  cursor: pointer;
  transition: background 0.1s;

  &:last-child { border-bottom: none; }
  &:hover { background: var(--neutral-25); }
  &.is-active { background: var(--primary-50); }
  /* Drop position indicator for drag ordering (above/below) */
  &.drop-before { box-shadow: inset 0 2px 0 var(--primary-500); }
  &.drop-after { box-shadow: inset 0 -2px 0 var(--primary-500); }
  &.drop-inside { box-shadow: inset 0 0 0 2px var(--primary-500); }
}

.gh-title-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.gh-title {
  font-size: var(--text-md, 15px);
  font-weight: 600;
  color: var(--primary-600, var(--primary-500));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
  line-height: 1.4;
}

.gh-row:hover .gh-title { text-decoration: underline; }

.gh-summary {
  margin: 5px 0 0;
  padding-left: 18px; /* aligns under the title (toggle width + gap) */
  font-size: var(--text-sm);
  color: var(--neutral-600);
  line-height: 1.55;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.gh-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
  padding-left: 18px;
  font-size: var(--text-xs);
  color: var(--neutral-400);

  .pill { opacity: 0.85; }
}

.gh-more-tags {
  font-size: var(--text-xs);
  color: var(--neutral-400);
}

.gh-rxn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: var(--text-xs);
  color: var(--neutral-500);

  &.down { color: var(--neutral-400); }
  svg { flex-shrink: 0; }
}

.list-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-8) 0;

  p { margin: 0; }
}

/* ── skeleton rows ── */
.sk-row { cursor: default; }

/* The pagination footer (.panel-foot/.pager/.pg) is shared via the global .it-shell */

/* List export button — identical to IssueListView's .il-export-btn */
.il-export-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  padding: 0 10px;
  font: inherit;
  font-size: var(--text-xs);
  color: var(--neutral-600);
  background: var(--neutral-0);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  cursor: pointer;

  &:hover:not(:disabled) {
    color: var(--success-dark);
    border-color: var(--success-base);
    background: var(--success-light);
  }
  &:disabled { opacity: 0.55; cursor: default; }
}

/* ── Tree controls inside the title cell ── */
.tree-toggle {
  border: none;
  background: none;
  color: var(--neutral-500);
  cursor: pointer;
  width: 14px;
  flex-shrink: 0;
  padding: 0;
  font-size: 10px;
}

.tree-toggle-spacer {
  display: inline-block;
  width: 14px;
  flex-shrink: 0;
}

.vis-badge { font-size: 10px; }

.tree-actions { display: none; margin-left: 6px; }
.row:hover .tree-actions { display: inline-flex; gap: 2px; }

.tree-act {
  border: none;
  background: none;
  color: var(--neutral-400);
  cursor: pointer;
  font-size: 9px;
  padding: 1px 2px;

  &:hover { color: var(--neutral-700); }
}

.sr-space {
  font-size: var(--text-xs);
  color: var(--neutral-400);
  white-space: nowrap;
}

/* ── Doc panel — side mode reuses the issue detail-panel card, page mode fills the row ── */
.doc-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.doc-page {
  flex: 1;
  min-width: 0;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-sm);
}

/* ── Document header: one row (code left / actions right), wrapping the action group to the next
   row when it no longer fits — the same behaviour as the issue side panel. Every button stays in
   the group, so nothing is pinned over anything else. ── */
.doc-panel .dp-header-actions .header-btn { white-space: nowrap; }

/* Popup (modal) view mode — a fixed overlay above the list plus a centered card */
.doc-overlay {
  position: fixed;
  inset: 0;
  background: var(--overlay-strong, rgba(0, 0, 0, 0.45));
  z-index: 1000;
}

.doc-modal {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: min(960px, 94vw);
  height: min(86vh, 900px);
  z-index: 1001;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xl);
}

.btn-ghost.is-on {
  color: var(--primary-600);
  border-color: var(--primary-300);
  background: var(--primary-50);
}

/* ── Editor (new / edit) — same structure as the issue register form ── */
.doc-edit-form {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.doc-edit {
  position: relative; /* drop-overlay anchor */
  display: flex;
  flex-direction: column;
  gap: 10px;
}

/* drag-and-drop overlay — identical to IssueRegisterModal */

/* ── attachment cards — a copy of IssueRegisterModal's fa-* ── */
.fa-pending-wrap { margin: 0; }

.fa-header {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: var(--space-2);
  margin-bottom: var(--space-1);
}

.fa-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-500);
  display: flex;
  align-items: center;
  gap: var(--space-1);
}

.fa-count {
  font-family: var(--font-mono);
  font-size: var(--text-xxs);
  color: var(--neutral-500);
}

.fa-add-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--primary-500);
  cursor: pointer;
  padding: 2px 8px;
  border-radius: var(--radius-md);
  transition: background 0.1s;

  &:hover { background: var(--primary-50); }
}

.fa-input { display: none; }

.fa-scroll {
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;

  &::-webkit-scrollbar { display: none; }
}

.fa-cards {
  display: flex;
  gap: var(--space-2);
  padding: var(--space-1) 0;
}

.fa-card {
  position: relative;
  width: 80px;
  flex-shrink: 0;
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: var(--neutral-0);

  &:hover {
    border-color: var(--primary-400);

    .fa-card-del { opacity: 1; }
  }

  &.fa-card-new { border-style: dashed; }
}

.fa-thumb {
  width: 80px;
  height: 56px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: var(--neutral-50);

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  &.fa-thumb-icon { background: var(--neutral-100); }
}

.fa-ext {
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  font-weight: 700;
  color: var(--neutral-500);
  text-transform: uppercase;
}

.fa-card-info { padding: 4px 6px; }

.fa-card-name {
  display: block;
  font-size: var(--text-xxs);
  color: var(--neutral-700);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.3;
}

.fa-card-size {
  font-family: var(--font-mono);
  font-size: var(--text-xxs);
  color: var(--neutral-500);
}

.fa-card-del {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 18px;
  height: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--radius-sm);
  background: rgba(255, 255, 255, 0.9);
  color: var(--neutral-400);
  font-size: var(--text-sm);
  cursor: pointer;
  line-height: 1;
  opacity: 0;
  transition: opacity 0.15s;

  &:hover { color: var(--danger-base); }
}

.fa-new-badge {
  position: absolute;
  top: 2px;
  left: 2px;
  font-size: var(--text-xxxs);
  font-weight: 700;
  color: var(--primary-600);
  background: rgba(255, 255, 255, 0.9);
  padding: 0 4px;
  border-radius: var(--radius-sm);
}

.fa-empty {
  text-align: left;
  font-size: var(--text-xs);
  padding: 4px 0 2px;
}

.fa-error {
  font-size: var(--text-xs);
  color: var(--danger-base);
  margin-top: var(--space-1);
}

.header-label {
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--neutral-500);
}

.header-parent {
  font-size: var(--text-xs);
  color: var(--primary-500);
  font-family: var(--font-mono);
}

.divider {
  height: 1px;
  background: var(--neutral-100);
  margin: var(--space-2) 0;
  flex-shrink: 0;
}

.props {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: var(--space-2) var(--space-3);
  background: var(--neutral-25, var(--neutral-50));
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  flex-shrink: 0;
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
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex: 1;
  min-width: 0;
}

.prop-value-ro {
  font-size: var(--text-sm);
  color: var(--neutral-700);
}

/* tags — combobox styles copied from the issue register form */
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

.tag-input {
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

  &::placeholder { color: var(--neutral-400); }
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

.title-input {
  width: 100%;
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: 700;
  color: var(--neutral-950);
  border: none;
  border-bottom: 2px solid var(--primary-500);
  background: transparent;
  padding: 2px 0 6px;
  outline: none;
  flex-shrink: 0;
}

.summary-input {
  width: 100%;
  border: none;
  border-bottom: 1px dashed var(--neutral-200);
  background: transparent;
  color: var(--neutral-600);
  font: inherit;
  font-size: var(--text-sm);
  padding: 2px 0 4px;
  outline: none;
  flex-shrink: 0;

  &:focus { border-bottom-color: var(--primary-400); }
  &::placeholder { color: var(--neutral-400); }
}

.edit-body {
  /* Grow to fill the panel; a floor keeps the editor tall while the props
     section below stays reachable by scrolling the body. */
  flex: 1;
  min-height: 260px;
  display: flex;
  flex-direction: column;

  :deep(.editor-outer) {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  :deep(.editor-wrap) {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  :deep(.editor-content) {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  }
  :deep(.source-pane) {
    flex: 1;
    min-height: 0;
  }
  :deep(.source-text) {
    height: 100%;
  }
}

/* ── People (author / last editor) ── */
.doc-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.meta-people {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.meta-edited {
  font-size: var(--text-xs);
  color: var(--neutral-500);
}

.person {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;

  &:hover .person-name { color: var(--primary-500); text-decoration: underline; }
}

.person-name {
  font-size: var(--text-xs);
  color: var(--neutral-600);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 110px;
}

/* ── Tags ── */
.doc-tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: var(--space-2);
}

/* Tags/visibility footer below the body — separated from the body by a divider */
.doc-props-footer {
  margin-top: 24px;
  border-top: 1px solid var(--neutral-100);
  padding-top: 12px;
}

.tag-pill { gap: 2px; }

.tag-remove {
  border: none;
  background: none;
  color: var(--neutral-400);
  cursor: pointer;
  font-size: 11px;
  padding: 0 1px;

  &:hover { color: var(--danger-base, var(--neutral-700)); }
}

/* quick tag input on the VIEW screen (the edit form uses the .tag-field combobox) */
.tag-quick-input {
  /* Same box as .pill-sm (uno shortcut: text-xxs, 2px 7px, 1px border) — only the dashed border differs. */
  box-sizing: border-box;
  height: auto;
  margin: 0;
  border: 1px dashed var(--neutral-200);
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--neutral-700);
  font: inherit;
  font-size: var(--text-xxs);
  font-weight: 500;
  line-height: inherit;
  padding: 2px 7px;
  width: 64px;
  outline: none;
  transition: width 0.15s, border-color 0.15s;

  &::placeholder { color: var(--neutral-400); }
  &:focus { width: 120px; border-color: var(--primary-400); }
}

/* ── Visibility / team multi-select ── */
.doc-visibility {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: var(--space-2);
  font-size: var(--text-xs);
  color: var(--neutral-500);
}

.vis-teams {
  font-size: var(--text-xs);
  color: var(--neutral-600);
}

/* Attachment list in view mode — the same footer row as doc-visibility */
.doc-attachments {
  display: flex;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: var(--space-2);
  font-size: var(--text-xs);
  color: var(--neutral-500);

  .dp-comment-attachments { margin-top: 0; }
}

.team-checks {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.team-check {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  cursor: pointer;

  input { margin: 0; }
}

/* ── GitHub-Docs-like 3-column layout (page mode): nav | article | toc ── */
.dp-body.docs-layout {
  display: flex;
  align-items: flex-start;
  gap: 32px;
  position: relative; /* the positioning context for the collapsed rail's floating expand button */
}

.docs-nav {
  flex: 0 0 240px;
  position: sticky;
  top: 0;
  max-height: calc(100vh - 220px);
  overflow-y: auto;
  border-right: 1px solid var(--neutral-100);
  padding-right: 12px;
}

.docs-nav-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: var(--text-xs);
  font-weight: 700;
  color: var(--neutral-900);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 6px 10px;
  margin-bottom: 4px;
}

/* Floating button that re-expands the collapsed right rail — takes no layout space in either axis */
.rail-expand {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid var(--neutral-200);
  background: var(--neutral-0);
  color: var(--neutral-500);
  border-radius: 50%;
  box-shadow: var(--shadow-sm);
  cursor: pointer;
  transition: all 0.1s;
  z-index: 6;

  &:hover {
    color: var(--primary-500);
    background: var(--primary-50);
    border-color: var(--primary-300);
  }
}

.docs-nav-item {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 5px 10px;
  border-radius: var(--radius-md);
  font-size: var(--text-sm);
  color: var(--neutral-600);
  cursor: pointer;
  user-select: none;

  &:hover { background: var(--neutral-50); color: var(--neutral-800); }
  &.active {
    background: var(--primary-50);
    color: var(--primary-700, var(--primary-500));
    font-weight: 600;
  }
}

.docs-nav-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.docs-article {
  flex: 1;
  min-width: 0;
  max-width: 860px;
}

.docs-article .dp-title {
  font-size: var(--text-2xl, 28px);
  margin-bottom: var(--space-2);
}

/* GitHub Docs-style intro paragraph — the summary under the title */
.docs-intro {
  margin: 0 0 var(--space-3);
  font-size: var(--text-md, 15px);
  color: var(--neutral-500);
  line-height: 1.6;
}

.docs-breadcrumb {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: var(--text-xs);
  color: var(--neutral-500);
  margin-bottom: var(--space-3);
}

.crumb-link {
  cursor: pointer;
  color: var(--primary-500);

  &:hover { text-decoration: underline; }
}

.crumb-current { color: var(--neutral-700); font-weight: 500; }

.crumb-sep { color: var(--neutral-300); }

/* Icon-only header button — a 28×28 square (the counterpart to the issue side panel's icon-btn) */
.header-icon-btn {
  width: 28px;
  padding: 0;
  justify-content: center;
  flex-shrink: 0;
}

/* The [>] expand button before the breadcrumb, shown when the left doc tree is collapsed */
.crumb-expand {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--neutral-200);
  background: var(--neutral-0);
  color: var(--neutral-500);
  border-radius: var(--radius-sm);
  cursor: pointer;
  flex-shrink: 0;
  transition: all 0.1s;

  &:hover {
    color: var(--primary-500);
    border-color: var(--primary-300);
    background: var(--primary-50);
  }
}

/* ── "Was this helpful?" (feedback) ── */
.doc-feedback {
  margin-top: 32px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-lg);
  padding: var(--space-3) var(--space-4);
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.feedback-q {
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--primary-600, var(--primary-500));
}

.feedback-btns { display: inline-flex; gap: 6px; }

.feedback-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-full);
  background: var(--neutral-0);
  color: var(--neutral-600);
  font: inherit;
  font-size: var(--text-xs);
  font-weight: 600;
  cursor: pointer;
  transition: all 0.1s;

  &:hover { border-color: var(--neutral-300); background: var(--neutral-50); }

  &.up.active {
    color: var(--primary-600);
    border-color: var(--primary-300);
    background: var(--primary-50);
  }
  &.down.active {
    color: var(--danger-base, var(--danger));
    border-color: var(--danger-light, var(--neutral-200));
    background: var(--danger-light, var(--neutral-50));
  }
}

/* ── comments ── */
.doc-comments {
  margin-top: 28px;
  border-top: 1px solid var(--neutral-100);
  padding-top: 12px;
}

/* Comments — a copy of the dp-comment-* styles from IssueListView's side panel */
.dp-comment-item {
  display: flex;
  gap: var(--space-2);
  padding: var(--space-2) 0;

  & + & { border-top: 1px solid var(--neutral-50); }
  &:hover .dp-comment-actions { opacity: 1; }
}

.dp-comment-body {
  flex: 1;
  min-width: 0;
}

.dp-comment-meta {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  margin-bottom: 1px;

  strong {
    font-size: var(--text-xs);
    color: var(--neutral-800);
  }
  span {
    font-size: var(--text-xxs);
    color: var(--neutral-500);
  }
}

.comment-user-link {
  cursor: pointer;

  &:hover { color: var(--primary-500); text-decoration: underline; }
}

.dp-comment-actions {
  margin-left: auto;
  display: flex;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.15s;
}

.dp-comment-action-btn { white-space: nowrap; flex-shrink: 0; }

.dp-comment-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 6px; /* identical to IssueDetailModal's .comment-action-btn */
  font: inherit;
  font-size: var(--text-xxs);
  border: none;
  background: none;
  color: var(--neutral-500);
  cursor: pointer;
  border-radius: var(--radius-sm);
  transition: all 0.1s;

  &:hover {
    color: var(--neutral-700);
    background: var(--neutral-50);
  }

  &.danger:hover {
    color: var(--danger-base);
    background: var(--danger-light);
  }
}

.dp-comment-content {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--neutral-700);
  line-height: 1.5;
  word-break: break-word;

  // Markdown tables had no styling here, so a GFM table rendered as an unbordered blob.
  :deep(table) {
    margin: 6px 0;
    font-size: var(--text-xs);
    border-collapse: collapse;
  }
  :deep(th),
  :deep(td) {
    padding: 3px 6px;
    text-align: left;
    border: 1px solid var(--neutral-200);
  }
  :deep(th) {
    font-weight: 600;
    background: var(--neutral-50);
  }


  /* Block elements from marked — same rules as the issue side panel comments. */
  :deep(p), :deep(ul), :deep(ol), :deep(blockquote), :deep(pre),
  :deep(h1), :deep(h2), :deep(h3), :deep(h4), :deep(h5), :deep(h6) { margin: 0; }
  :deep(* + p), :deep(* + ul), :deep(* + ol), :deep(* + blockquote), :deep(* + pre),
  :deep(* + h1), :deep(* + h2), :deep(* + h3), :deep(* + h4), :deep(* + h5), :deep(* + h6) { margin-top: 6px; }
  :deep(ul), :deep(ol) {
    padding-left: var(--space-5);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  :deep(li) { margin: 0; line-height: 1.6; }
  :deep(li > p) { margin: 0; line-height: 1.6; }
  :deep(li > p + p) { margin-top: 4px; }
  :deep(li > ul), :deep(li > ol) { margin-top: 0; }
  :deep(blockquote) {
    padding-left: var(--space-3);
    color: var(--neutral-500);
    border-left: 3px solid var(--neutral-200);
  }
  :deep(code) {
    padding: 1px 4px;
    font-family: var(--font-mono);
    font-size: var(--text-xxs);
    background: var(--neutral-50);
    border-radius: 3px;
  }
  :deep(pre) {
    padding: var(--space-3);
    overflow-x: auto;
    background: var(--neutral-50);
    border-radius: var(--radius-md);
  }
  :deep(a) {
    color: var(--primary-500);
    text-decoration: underline;
    cursor: pointer;
  }
  :deep(a:hover) { color: var(--primary-600); }
  :deep(.mention-tag) {
    display: inline-block;
    color: var(--primary-600);
    background: var(--primary-50);
    padding: 0 5px;
    border-radius: var(--radius-sm);
    font-weight: 600;
    font-size: var(--text-xs);
    cursor: pointer;
    transition: background 0.1s;

    &:hover { background: var(--primary-100); }
  }
}

/* Comment edit form — identical to IssueDetailModal's comment-edit-area/textarea/submit/cancel */
.comment-edit-area {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin-top: 2px;
}

.comment-edit-btns {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-1);
}

.comment-textarea {
  width: 100%;
  min-height: 48px;
  padding: var(--space-2) var(--space-3) var(--space-1);
  font-family: var(--font-body);
  font-size: var(--text-sm);
  line-height: 1.5;
  color: var(--neutral-800);
  resize: vertical;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  transition: border-color 0.15s;

  &:focus {
    border-color: var(--primary-400);
    box-shadow: 0 0 0 2px var(--primary-50);
    outline: none;
  }

  &::placeholder { color: var(--neutral-400); }
}

.comment-submit {
  display: inline-flex;
  align-items: center;
  align-self: flex-end;
  gap: 4px;
  padding: 5px 14px;
  font: inherit;
  font-size: var(--text-xs);
  font-weight: 500;
  color: #fff;
  background: var(--primary-500);
  border: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background 0.15s;

  &:hover:not(:disabled) { background: var(--primary-600); }
  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
}

.comment-cancel {
  padding: 5px 14px;
  font: inherit;
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--neutral-500);
  background: none;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: all 0.15s;

  &:hover:not(:disabled) {
    color: var(--neutral-700);
    background: var(--neutral-50);
    border-color: var(--neutral-300);
  }
}

.dp-comment-composer { margin-top: var(--space-2); }

.dp-mention-wrap { position: relative; }

/* .doc-body typography is shared via the global .markup-body (main.scss).
   Only the gap between the title/meta block and the body is set here. */
.docs-article > .doc-body {
  margin-top: var(--space-5);
}

.doc-toc {
  flex: 0 0 auto; /* width comes from the drag resize (the inline tocWidth) */
  position: sticky;
  top: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border-left: 2px solid var(--neutral-100);
  padding-left: 12px;
  max-height: calc(100vh - 220px);
  overflow-y: auto;
}

/* Right rail drag resizer (same UX as the issue view's right info panel) */
.rail-resizer {
  flex: 0 0 12px;
  align-self: stretch;
  cursor: col-resize;
  display: flex;
  align-items: center;
  justify-content: center;

  &::after {
    content: "";
    width: 3px;
    height: 36px;
    border-radius: 2px;
    background: var(--neutral-150);
    transition: background 0.15s, height 0.15s;
  }

  &:hover::after {
    background: var(--primary-400);
    height: 56px;
  }
}

.rail-ver-label { margin-top: var(--space-2); }

.rail-version-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rail-ver-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  border: none;
  background: none;
  font: inherit;
  padding: 4px 6px;
  border-radius: var(--radius-md);
  cursor: pointer;
  text-align: left;

  &:hover { background: var(--neutral-50); }
  &.active { background: var(--primary-50); }

  .rail-ver-ts { font-size: var(--text-xs); color: var(--neutral-700); }
  .rail-ver-by { font-size: var(--text-xxs, 11px); color: var(--neutral-400); }
}

/* Mobile bottom tabs — identical to IssueDetailModal's mobile-tab-bar */
.mobile-tab-bar {
  display: flex;
  gap: 0;
  margin-top: var(--space-3);
  border-top: 1px solid var(--neutral-100);
  border-bottom: 1px solid var(--neutral-100);
}

.mobile-tab {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  padding: var(--space-2) var(--space-3);
  margin-top: var(--space-1);
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--neutral-500);
  border: none;
  background: none;
  border-bottom: 2px solid transparent;
  cursor: pointer;
  transition: all 0.15s;

  &.active {
    color: var(--primary-600);
    border-bottom-color: var(--primary-500);
  }
}

.mobile-tab-count {
  font-family: var(--font-mono);
  font-size: var(--text-xxs);
  background: var(--neutral-100);
  color: var(--neutral-500);
  padding: 0 6px;
  border-radius: var(--radius-full);
}

.toc-item {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  cursor: pointer;
  padding: 2px 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  &:hover { color: var(--primary-500); }
  &.lv-2 { padding-left: 10px; }
  &.lv-3 { padding-left: 20px; }
}

.section-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-500);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin-bottom: 6px;
}

.section-empty {
  font-size: var(--text-xs);
  color: var(--neutral-400);
}

.doc-backlinks {
  margin-top: 28px;
  border-top: 1px solid var(--neutral-100);
  padding-top: 12px;
}

.backlink-item {
  display: block;
  border: none;
  background: none;
  color: var(--primary-500);
  font: inherit;
  font-size: var(--text-sm);
  cursor: pointer;
  padding: 3px 0;
  text-align: left;

  &:hover { text-decoration: underline; }
}

.mini-btn {
  border: none;
  background: none;
  color: var(--primary-500);
  font-size: var(--text-xs);
  cursor: pointer;
  padding: 2px 4px;

  &:hover { text-decoration: underline; }
}

/* ── Versions ── */
.versions-drawer {
  margin-top: 24px;
  border-top: 1px solid var(--neutral-100);
  padding-top: 12px;
}

.version-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 220px;
  overflow-y: auto;
}

.version-item {
  display: flex;
  align-items: center;
  gap: 10px;
  border: none;
  background: none;
  font: inherit;
  font-size: var(--text-xs);
  color: var(--neutral-700);
  padding: 5px 6px;
  border-radius: var(--radius-md);
  cursor: pointer;
  text-align: left;

  &:hover { background: var(--neutral-50); }
  &.active { background: var(--primary-50); }

  .ver-ts { flex: 0 0 auto; color: var(--neutral-500); }
  .ver-by { flex: 0 0 auto; }
  .ver-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--neutral-500); }
}

.version-detail { margin-top: 10px; }

.version-actions {
  display: flex;
  gap: 6px;
  margin-bottom: 10px;
}

.version-body {
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  padding: 12px;
  max-height: 320px;
  overflow-y: auto;
}

.diff-body {
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  padding: 8px 0;
  max-height: 320px;
  overflow-y: auto;
  font-family: var(--font-mono, monospace);
  font-size: var(--text-xs);
}

.diff-line {
  display: flex;
  gap: 6px;
  padding: 1px 10px;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--neutral-600);

  &.add { background: var(--success-light, var(--neutral-50)); color: var(--success-dark, var(--neutral-800)); }
  &.del { background: var(--danger-light, var(--neutral-50)); color: var(--danger-dark, var(--neutral-800)); text-decoration: line-through; }

  .diff-mark { flex: 0 0 10px; user-select: none; }
}

@media (max-width: 1100px) {
  .docs-nav, .crumb-expand { display: none; }
}

@media (max-width: 900px) {
  /* Two rows: title + 공개범위 chips on the first, the filters and 새 문서 on the second. The chip
     row scrolls sideways rather than wrapping, the same way the issue list treats its status
     toggles, and the filter row keeps everything on one line. */
  .cat-chip-row {
    flex: 1 1 0;
    min-width: 0;
    justify-content: flex-end;
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
    &::-webkit-scrollbar { display: none; }
    .cat-chip { flex-shrink: 0; }
  }
  .filter-group {
    width: 100%;
    flex-wrap: nowrap;
  }
  .search-wrap {
    flex: 1 1 35%;
    min-width: 0;

    .field-search { width: 100%; min-width: 0; }
  }
  .filter-group :deep(.ac-wrap) { flex: 0 1 28%; min-width: 0; }
  .desktop-create-btn { flex: 0 0 auto; }

  .page-layout { flex-direction: column; }
  /* !important: has to override the inline width from the desktop drag resize */
  .detail-panel { width: 100% !important; }
  .panel-resizer { display: none; }
  .doc-toc, .rail-toc, .rail-resizer { display: none; }
  /* On mobile the side preview would stack on top of the list, so show only the document */
  .page-layout.mobile-doc-open .main-area { display: none; }
  /* Same metrics as the issue view's header buttons — the two screens sit side by side in the
     same app and these were visibly smaller. */
  .dp-header-actions .header-btn {
    padding: 0 8px;
    font-size: var(--text-xs);
    gap: 4px;

    svg { width: 13px; height: 13px; }
  }
  /* Only 수정 keeps its word, as in the issue view. */
  .dp-header-actions .hb-label {
    display: none;
  }

  /* Same as the issue view on a phone: the panel scrolls as one piece, so the header rides up with
     the content instead of being shown and hidden — nothing appears or disappears mid-scroll, so
     nothing jumps. What is left at the top is the app bar and the document title. */
  .doc-panel {
    overflow-y: auto;
  }
  .doc-panel .dp-header {
    flex-shrink: 0;
  }
  .doc-panel .dp-body {
    overflow: visible;
    min-height: 0;
  }
  .hdr-more {
    position: relative;
  }
  .hdr-more-menu {
    position: absolute;
    top: calc(100% + 4px);
    right: 0;
    z-index: 30;
    min-width: 180px;
    padding: 4px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    background: var(--neutral-0);
    border: 1px solid var(--neutral-200);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-md);

    .hdr-more-danger { color: var(--danger-base); }
  }

  /* Path and title pin together once the header is gone — the breadcrumb is how you get back out
     of a document, so it has to stay reachable. The padding gives the pinned block air; the
     matching negative margin keeps it from moving before it pins. */
  .doc-panel .docs-article-head {
    position: sticky;
    top: 0;
    z-index: 5;
    padding-top: var(--space-3);
    margin-top: calc(var(--space-3) * -1);
    padding-bottom: var(--space-1);
    background: var(--neutral-0);
  }
}

/* Footer degradation, same as the issue list: measured against .panel, because the column narrows
   when the side preview opens, not when the window does. Step 1 drops the button label, step 2
   wraps the pager onto its own line. */
.panel {
  container-type: inline-size;
}

.foot-info {
  white-space: nowrap;
}

.il-export-btn {
  white-space: nowrap;
}

@container (max-width: 620px) {
  .foot-btn-label {
    display: none;
  }
  .il-export-btn {
    padding: 0 8px;
  }
}

@container (max-width: 470px) {
  .panel-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    row-gap: var(--space-2);
  }
  .foot-left { justify-content: flex-start; }
  .foot-actions { justify-content: flex-end; }
  .pager {
    order: 3;
    flex: 1 1 100%;
    flex-wrap: wrap;
    justify-content: center;
  }
}
</style>
