<template>
  <div class="release-wrap">
    <!-- Project Tabs (skip the header teleport when anonymously locked — avoids a crash from a
         missing Teleport target) -->
    <Teleport v-if="!issueStore.readOnly && headerSlotReady" to=".header-project-slot">
      <ProjectPicker
        v-model="filterProject"
        :projects="issueStore.userProjects"
        all-option
        :all-label="t('views.release.tabAll')"
        :counts="projectTabCounts"
      />
    </Teleport>

    <!-- Status Tabs + Filters -->
    <div class="tab-bar">
      <button class="tab" :class="{ active: tab === 'planned' }" @click="tab = 'planned'">
        <svg class="tab-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('release')"></svg>
        {{ t('views.release.tabPlanned') }} <span class="tab-count">{{ plannedReleases.length }}</span>
      </button>
      <button class="tab" :class="{ active: tab === 'in_progress' }" @click="tab = 'in_progress'">
        <svg class="tab-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('release')"></svg>
        {{ t('views.release.tabInProgress') }} <span class="tab-count">{{ inProgressReleases.length }}</span>
      </button>
      <button class="tab" :class="{ active: tab === 'released' }" @click="tab = 'released'">
        <svg class="tab-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('list-checks')"></svg>
        {{ t('views.release.tabReleased') }} <span class="tab-count">{{ releasedReleases.length }}</span>
      </button>
      <div class="tab-spacer"></div>
      <span class="cat-chip-row">
        <button type="button" class="cat-chip cat-mine" :class="{ active: filterMine }" @click="filterMine = !filterMine">
          <svg class="cat-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('user')"></svg>
          {{ t('common.mine') }}
        </button>
        <button
          v-for="cat in allStatusCategories" :key="cat"
          type="button"
          class="cat-chip"
          :class="['cat-' + cat, { active: isCatActive(cat) }]"
          @click="toggleCatChip(cat)"
        >
          <svg class="cat-icon" viewBox="0 0 24 24" v-html="categoryIcon(cat)"></svg>
          {{ t('category.' + cat) }}
        </button>
      </span>
      <!-- Search and 새 배포 travel together: on a narrow bar the pair drops to its own line, below
           the filter chips. -->
      <div class="tab-bar-actions">
      <div class="search-wrap">
        <input v-model="releaseSearch" type="search" :placeholder="t('views.release.searchPlaceholder')" class="field field-search" />
        <button type="button" class="search-btn" :title="releaseSearch ? t('views.release.resetTitle') : t('views.release.searchTitle')" @click="releaseSearch = ''">
          <svg v-if="releaseSearch" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('close')"></svg>
          <svg v-else fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('search')"></svg>
        </button>
      </div>
      <button v-if="!issueStore.readOnly" class="btn btn-primary tab-bar-create-btn" @click="openCreateRelease()">{{ t('views.release.createBtn') }}</button>
      </div>
    </div>

    <!-- Cards (vertical list) -->
    <div class="cards-list" ref="cardsListEl">
      <div v-if="currentReleases.length === 0" class="ui-empty empty">
        {{ tab === 'planned' ? t('views.release.emptyPlanned') : tab === 'in_progress' ? t('views.release.emptyInProgress') : t('views.release.emptyReleased') }}
      </div>

      <div v-for="release in currentReleases" :key="release.id" class="release-card" :id="`release-${release.id}`" :class="{ 'release-card-highlight': highlightReleaseId === release.id }">
        <!-- card header -->
        <div class="card-header">
            <button
              type="button"
              class="btn-collapse-sm"
              :class="{ collapsed: isCardCollapsed(release.id) }"
              :aria-expanded="!isCardCollapsed(release.id)"
              :title="isCardCollapsed(release.id) ? t('views.release.actions.expandTitle') : t('views.release.actions.collapseTitle')"
              @click="toggleCardCollapse(release.id)"
            >
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('chevron-down')"></svg>
            </button>
            <span class="card-proj-badge" :style="{ background: issueStore.getProjectById(release.projectId)?.color + '18', color: issueStore.getProjectById(release.projectId)?.color, borderColor: issueStore.getProjectById(release.projectId)?.color + '40' }">{{ issueStore.getProjectName(release.projectId) }}</span>
            <div class="card-left">
              <span class="card-code card-code-copy" @click="copyReleaseCode(release)" :title="codeCopiedId === release.id ? t('views.release.actions.shareCopied') : t('views.release.actions.copyCode')">{{ releaseDisplayCode(release) }}<span v-if="codeCopiedId === release.id" class="copy-tip">{{ t('views.release.actions.shareCopied') }}</span></span>
              <strong class="card-title">{{ release.title }}</strong>
              <span v-if="release.isPublic" class="release-public-badge" :title="t('views.release.publicBadgeTitle')">{{ t('views.release.publicBadge') }}</span>
            </div>
            <div class="card-right">
            <div class="card-center">
              <span class="card-date">{{ formatDate(release.scheduledDate) }}</span>
              <span class="card-issue-count">{{ t('views.release.linkedCount', { n: getLinkedCount(release.id) }) }}</span>
              <span v-if="unresolvedCount(release) > 0" class="card-warn" :title="t('views.release.unresolvedTitle')">
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('alert')"></svg>
                {{ t('views.release.unresolvedWarn', { n: unresolvedCount(release) }) }}
              </span>
            </div>
            <div class="card-actions">
              <button v-if="release.status === 'planned' && !issueStore.readOnly" class="btn-start-sm" :disabled="releaseCompletingId === release.id" @click="doStart(release.id)">
                <span v-if="releaseCompletingId === release.id" class="btn-spin"></span>
                <svg v-else fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="statusCatIcon('in_progress')"></svg>
                {{ t('views.release.actions.markInProgress') }}
              </button>
              <button v-if="release.status === 'in_progress' && !issueStore.readOnly" class="btn-start-sm" :disabled="releaseCompletingId === release.id" :title="t('views.release.actions.unstartTitle')" @click="doUnstart(release.id)">
                <span v-if="releaseCompletingId === release.id" class="btn-spin"></span>
                <svg v-else fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('history')"></svg>
                {{ t('views.release.actions.markUnstarted') }}
              </button>
              <button v-if="release.status !== 'released' && !issueStore.readOnly" class="btn-complete-sm" :disabled="releaseCompletingId === release.id || unresolvedCount(release) > 0" :title="unresolvedCount(release) > 0 ? t('views.release.unresolvedTitle') : ''" @click="doComplete(release.id)">
                <span v-if="releaseCompletingId === release.id" class="btn-spin"></span>
                <svg v-else fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="statusCatIcon('done')"></svg>
                {{ t('views.release.actions.markReleased') }}
              </button>
              <button v-if="release.status !== 'released' && !issueStore.readOnly" class="btn-add-issue-sm" @click="openAddIssueModal(release)">
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('plus')"></svg>
                {{ t('views.release.actions.addIssue') }}
              </button>
              <button v-if="release.status === 'released' && !issueStore.readOnly" class="btn-uncomplete" :disabled="releaseCompletingId === release.id" @click="doUncomplete(release.id)" :title="t('views.release.actions.uncompleteTitle')">
                <span v-if="releaseCompletingId === release.id" class="btn-spin"></span>
                <svg v-else fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('history')"></svg>
                {{ t('views.release.actions.markUnreleased') }}
              </button>
              <button v-if="release.status !== 'released' && !issueStore.readOnly" class="btn-edit-sm" @click="openEditRelease(release)" :title="t('views.release.actions.editTitle')">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('edit')"></svg>
              </button>
              <button class="btn-history-sm" @click="openHistory(release)" :title="t('views.release.actions.historyTitle')">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('history')"></svg>
              </button>
              <div class="share-dd" @click.stop>
                <button class="btn-share-sm" @click="toggleShareMenu(release.id)" :title="copiedReleaseId === release.id ? t('views.release.actions.shareCopied') : t('views.release.actions.shareTitle')">
                  <svg v-if="copiedReleaseId !== release.id" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('link')"></svg>
                  <svg v-else fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('check')"></svg>
                </button>
                <div v-if="shareMenuOpen === release.id" class="share-dd-list">
                  <button type="button" class="share-dd-item" @click="copyReleaseSummary(release)">{{ t('views.release.actions.copySummary') }}</button>
                  <button type="button" class="share-dd-item" @click="copyReleaseLink(release)">{{ t('views.release.actions.shareLinkCopy') }}</button>
                </div>
              </div>
              <button v-if="!issueStore.readOnly" class="btn-del-sm" :disabled="releaseDeletingId === release.id" @click="doDelete(release.id)" :title="t('common.delete')">
                <span v-if="releaseDeletingId === release.id" class="btn-spin"></span>
                <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('trash')"></svg>
              </button>
            </div>
            </div>
        </div>

        <!-- linked issues table -->
        <div v-if="!isCardCollapsed(release.id)" class="card-body">
          <template v-if="linked[release.id]?.loading && (linked[release.id]?.items.length ?? 0) === 0">
            <div v-for="i in 4" :key="`sk-rel-${release.id}-${i}`" class="issue-row desktop-issue sk-issue-row" :class="{ 'has-dev-col': showDevCol, 'has-res-col': showResolutionCol }">
              <div><Skeleton width="50" height="14" /></div>
              <div style="justify-self: flex-start; width: 100%;"><Skeleton width="80%" height="14" /></div>
              <div><Skeleton width="40" height="20" radius="var(--radius-full)" /></div>
              <div><Skeleton width="70" height="20" radius="var(--radius-full)" /></div>
              <div v-if="showResolutionCol"><Skeleton width="56" height="20" radius="var(--radius-full)" /></div>
              <div v-if="showDevCol"><Skeleton width="56" height="20" radius="var(--radius-full)" /></div>
              <div><Skeleton width="50" height="14" /></div>
              <div><Skeleton width="22" height="22" shape="circle" /></div>
              <div><Skeleton width="50" height="12" /></div>
              <div><Skeleton width="50" height="12" /></div>
              <div></div>
            </div>
          </template>
          <div v-else-if="getLinkedCount(release.id) === 0" class="no-issues">{{ t('views.release.noLinked') }}</div>
          <template v-else>
            <!-- desktop: standard grid -->
            <div class="list-head issue-head desktop-issue" :class="{ 'has-dev-col': showDevCol, 'has-res-col': showResolutionCol }">
              <div class="ih-code"><span class="sortable" @click.stop="toggleSort(release.id, 'code')">{{ t('views.release.col.code') }}<span class="sort-arrow" v-if="getSort(release.id).key === 'code'"><svg class="sort-arrow-svg" :class="{ 'is-desc': getSort(release.id).dir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span></div>
              <div class="ih-title"><span class="sortable" @click.stop="toggleSort(release.id, 'title')">{{ t('views.release.col.title') }}<span class="sort-arrow" v-if="getSort(release.id).key === 'title'"><svg class="sort-arrow-svg" :class="{ 'is-desc': getSort(release.id).dir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span></div>
              <div class="ih-filter-cell">
                <span class="sortable" @click.stop="toggleSort(release.id, 'type')">{{ t('views.release.col.type') }}<span class="sort-arrow" v-if="getSort(release.id).key === 'type'"><svg class="sort-arrow-svg" :class="{ 'is-desc': getSort(release.id).dir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span>
                <HeaderFilter
                  :model-value="filterTypeByRelease[release.id] || []"
                  @update:model-value="v => filterTypeByRelease[release.id] = v as string[]"
                  :open="!!typeFilterOpenMap[release.id]"
                  @update:open="v => openColumnMenu(typeFilterOpenMap, release.id, v)"
                  :options="typeFilterOptions"
                  :title="t('views.release.col.typeFilter')"
                  :search-placeholder="t('views.headerFilter.searchPlaceholder')"
                  multiple
                  compact
                  teleport
                >
                  <template #item="{ opt }">
                    <span class="pill" :style="typeHexMap[opt.value] ? { background: typeHexMap[opt.value] + '18', color: typeHexMap[opt.value] } : {}">
                      <svg class="pill-cat-icon" viewBox="0 0 24 24" v-html="typeIcon(opt.value)"></svg>
                      {{ opt.label }}
                    </span>
                  </template>
                </HeaderFilter>
              </div>
              <div class="ih-filter-cell">
                <span class="sortable" @click.stop="toggleSort(release.id, 'status')">{{ t('views.release.col.status') }}<span class="sort-arrow" v-if="getSort(release.id).key === 'status'"><svg class="sort-arrow-svg" :class="{ 'is-desc': getSort(release.id).dir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span>
                <StatusCategoryFilter
                  :model-value="filterStatusCategoryByRelease[release.id] || []"
                  @update:model-value="v => filterStatusCategoryByRelease[release.id] = v"
                  :open="!!statusCatOpenMap[release.id]"
                  @update:open="v => openColumnMenu(statusCatOpenMap, release.id, v)"
                  :title="t('views.release.col.statusFilter')"
                  compact
                  teleport
                />
              </div>
              <div v-if="showResolutionCol"><span class="sortable" @click.stop="toggleSort(release.id, 'resolution')">{{ t('issue.resolution') }}<span class="sort-arrow" v-if="getSort(release.id).key === 'resolution'"><svg class="sort-arrow-svg" :class="{ 'is-desc': getSort(release.id).dir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span></div>
              <div v-if="showDevCol">{{ t('views.release.col.devStage') }}</div>
              <div><span class="sortable" @click.stop="toggleSort(release.id, 'priority')">{{ t('views.release.col.priority') }}<span class="sort-arrow" v-if="getSort(release.id).key === 'priority'"><svg class="sort-arrow-svg" :class="{ 'is-desc': getSort(release.id).dir === 'asc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span></div>
              <div class="ih-assignee ih-filter-cell">
                <span class="sortable" @click.stop="toggleSort(release.id, 'assigneeId')">{{ t('views.release.col.assignee') }}<span class="sort-arrow" v-if="getSort(release.id).key === 'assigneeId'"><svg class="sort-arrow-svg" :class="{ 'is-desc': getSort(release.id).dir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span>
                <AssigneeFilter
                  :model-value="filterAssigneeByRelease[release.id] || []"
                  @update:model-value="v => filterAssigneeByRelease[release.id] = v"
                  :open="!!assigneeFilterOpenMap[release.id]"
                  @update:open="v => openColumnMenu(assigneeFilterOpenMap, release.id, v)"
                  :title="t('views.release.col.assigneeFilter')"
                  :options="assigneeFilterOptions(release.projectId)"
                  teleport
                />
              </div>
              <div><span class="sortable" @click.stop="toggleSort(release.id, 'startDate')">{{ t('views.release.col.startDate') }}<span class="sort-arrow" v-if="getSort(release.id).key === 'startDate'"><svg class="sort-arrow-svg" :class="{ 'is-desc': getSort(release.id).dir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span></div>
              <div><span class="sortable" @click.stop="toggleSort(release.id, 'endDate')">{{ t('views.release.col.endDate') }}<span class="sort-arrow" v-if="getSort(release.id).key === 'endDate'"><svg class="sort-arrow-svg" :class="{ 'is-desc': getSort(release.id).dir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span></div>
              <div></div>
            </div>
            <div
              v-for="issue in getDisplayedIssues(release.id)" :key="issue.id"
              class="issue-row desktop-issue"
              :class="{ 'is-sub-row': isSubRow(release.id, issue), 'has-dev-col': showDevCol, 'has-res-col': showResolutionCol }"
              @click="openIssue(issue)"
            >
              <div><span class="ir-code">{{ issue.code }}</span></div>
              <div class="ih-title"><svg v-if="issue.parentId" class="sub-row-icon" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('sub-issues')"></svg><span v-if="issue.tags && issue.tags.length" class="title-tag-chip">{{ issue.tags[0] }}</span><span class="ir-title">{{ issue.title }}</span><button
                  v-if="getSubIssueCount(issue.id)"
                  type="button"
                  class="sub-inline-badge"
                  :class="{ expanded: isExpanded(issue.id) }"
                  :aria-pressed="isExpanded(issue.id)"
                  :title="t('views.issueListView.toggleSubInline')"
                  @click.stop="toggleExpand(issue)"
                ><svg viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('sub-issues')"></svg>{{ getSubIssueCount(issue.id) }}</button></div>
              <div><span class="pill pill-sm" :style="typeHexMap[issue.type] ? { background: typeHexMap[issue.type] + '18', color: typeHexMap[issue.type] } : {}"><svg class="pill-cat-icon" viewBox="0 0 24 24" v-html="typeIcon(issue.type)"></svg>{{ typeLabelMap[issue.type] }}</span></div>
              <div @click.stop><button class="pill" :class="statusToneMap[issue.status]" @click="canEditRow(issue) && toggleMenu(issue.id, $event)"><svg class="pill-cat-icon" viewBox="0 0 24 24" :style="{ color: statusHexMap[issue.status] || '' }" v-html="statusCatIcon(issue.status)"></svg>{{ statusLabelMap[issue.status] }} <svg v-if="canEditRow(issue)" class="pill-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="10" height="10" v-html="actionIcon('chevron-down')"></svg></button></div>
              <div v-if="showResolutionCol">
                <span v-if="issue.resolution" class="pill pill-sm" :style="resolutionHexMap[issue.resolution] ? { background: resolutionHexMap[issue.resolution] + '18', color: resolutionHexMap[issue.resolution] } : {}">{{ resolutionLabelMap[issue.resolution] || issue.resolution }}</span>
                <span v-else class="ir-res-empty" :title="t('views.release.unresolvedTitle')">—</span>
              </div>
              <div v-if="showDevCol">
                <span v-if="devStageKey(issue.code)" class="dev-chip" :class="'dev-' + devStageKey(issue.code)" :title="devTooltip(issue.code)">{{ t('agent.devStatus.stage.' + devStageKey(issue.code)) }}</span>
                <!-- Blank means "no local branches", which is a real answer — so while the scan is
                     still running it has to say so, or an unfinished column reads as a finished one. -->
                <LoadingInline v-else-if="devScanning" :label="t('views.release.devScanning')" />
              </div>
              <div><span class="pill pill-sm prio-pill" :class="priorityToneMap[issue.priority]"><span class="prio-icon" v-html="priorityIcon(issue.priority)"></span>{{ priorityLabelMap[issue.priority] }}</span></div>
              <div class="ih-assignee">
                <UserAvatar v-if="issue.assigneeId" :id="issue.assigneeId" :size="20" />
                <span class="ir-assignee-name">{{ issueStore.getAssigneeName(issue.assigneeId) }}</span>
              </div>
              <div><span class="ir-date">{{ formatShortDate(issue.startDate) }}</span></div>
              <div><span class="ir-date">{{ formatShortDate(issue.endDate) }}</span></div>
              <div @click.stop>
                <button v-if="canEditRow(issue)" class="btn-unlink" @click="unlinkIssue(issue)" :title="t('views.release.actions.unlink')">
                  <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('close')"></svg>
                </button>
              </div>
            </div>
            <!-- mobile: 2-row card -->
            <div
              v-for="issue in getDisplayedIssues(release.id)" :key="'m-' + issue.id"
              class="mobile-issue-row"
              :class="{ 'is-sub-row': isSubRow(release.id, issue) }"
              @click="openIssue(issue)"
            >
              <div class="mobile-issue-top">
                <span class="ir-code">{{ issue.code }}</span>
                <svg v-if="issue.parentId" class="sub-row-icon" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('sub-issues')"></svg><span v-if="issue.tags && issue.tags.length" class="title-tag-chip">{{ issue.tags[0] }}</span><span class="ir-title">{{ issue.title }}</span>
                <button
                  v-if="getSubIssueCount(issue.id)"
                  type="button"
                  class="sub-inline-badge"
                  :class="{ expanded: isExpanded(issue.id) }"
                  :aria-pressed="isExpanded(issue.id)"
                  @click.stop="toggleExpand(issue)"
                >{{ t('views.issueListView.subItemsLabel', { n: getSubIssueCount(issue.id) }) }}</button>
                <span class="mobile-issue-status" @click.stop>
                  <button class="pill" :class="statusToneMap[issue.status]" @click="canEditRow(issue) && toggleMenu(issue.id, $event)"><svg class="pill-cat-icon" viewBox="0 0 24 24" :style="{ color: statusHexMap[issue.status] || '' }" v-html="statusCatIcon(issue.status)"></svg>{{ statusLabelMap[issue.status] }} <svg v-if="canEditRow(issue)" class="pill-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="10" height="10" v-html="actionIcon('chevron-down')"></svg></button>
                </span>
              </div>
              <div class="mobile-issue-bottom">
                <span class="pill pill-sm prio-pill" :class="priorityToneMap[issue.priority]"><span class="prio-icon" v-html="priorityIcon(issue.priority)"></span>{{ priorityLabelMap[issue.priority] }}</span>
                <span class="mobile-issue-assignee">
                  <UserAvatar v-if="issue.assigneeId" :id="issue.assigneeId" :size="20" />
                  {{ issueStore.getAssigneeName(issue.assigneeId) }}
                </span>
                <span v-if="showResolutionCol && issue.resolution" class="pill pill-sm" :style="resolutionHexMap[issue.resolution] ? { background: resolutionHexMap[issue.resolution] + '18', color: resolutionHexMap[issue.resolution] } : {}">{{ resolutionLabelMap[issue.resolution] || issue.resolution }}</span>
                <span v-else-if="showResolutionCol" class="ir-res-empty">—</span>
                <span class="ir-date">{{ formatShortDate(issue.endDate) }}</span>
                <button v-if="canEditRow(issue)" class="btn-unlink" @click.stop="unlinkIssue(issue)" :title="t('views.release.actions.unlink')">
                  <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('close')"></svg>
                </button>
              </div>
            </div>
          </template>
        </div>
      </div>
    </div>

    <!-- released tab pager -->
    <div v-if="tab === 'released' && releasedReleases.length > releasedPageSize" class="release-pager">
      <span class="release-pager-total">{{ t('views.release.pagerTotal', { n: releasedReleases.length }) }}</span>
      <div class="release-pager-btns">
        <button class="pg-btn" :disabled="releasedPage <= 1" @click="releasedPage--">{{ t('common.prev') }}</button>
        <span class="pg-info">{{ releasedPage }} / {{ releasedTotalPages }}</span>
        <button class="pg-btn" :disabled="releasedPage >= releasedTotalPages" @click="releasedPage++">{{ t('common.next') }}</button>
      </div>
    </div>

    <!-- create modal -->
    <div v-if="showCreate" class="modal-overlay" :style="{ zIndex: createZ }" @click.self="requestCloseCreate()">
      <div class="modal-content">
        <div class="modal-header" v-drag-handle>
          <span class="modal-label">{{ editingReleaseId ? t('views.release.modal.edit.title') : t('views.release.modal.create.title') }}</span>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="requestCloseCreate()">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
          </button>
        </div>
        <form class="modal-body" @submit.prevent="submitRelease">
          <div class="form-group">
            <label class="form-label">{{ t('views.release.modal.create.project') }}</label>
            <ProjectPicker v-model="form.projectId" :projects="issueStore.userProjects" :disabled="!!editingReleaseId" />
          </div>
          <div class="form-group">
            <label class="form-label">{{ t('views.release.modal.create.code') }}</label>
            <input v-model="form.code" type="text" required :placeholder="t('views.release.modal.create.codeHint')" class="field" />
          </div>
          <div class="form-group">
            <label class="form-label">{{ t('views.release.modal.create.titleLabel') }}</label>
            <input v-model="form.title" type="text" required :placeholder="t('views.release.modal.create.titlePlaceholder')" class="field" />
          </div>
          <div class="form-group">
            <label class="form-label">{{ t('views.release.modal.create.scheduledDate') }}</label>
            <DateField v-model="form.scheduledDate" required :clearable="false" />
          </div>
          <div class="form-group">
            <label class="release-public-toggle">
              <input v-model="form.isPublic" type="checkbox" />
              <span>{{ t('views.release.publicLabel') }}</span>
            </label>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-text" @click="requestCloseCreate()">{{ t('common.cancel') }}</button>
            <button type="submit" class="btn btn-primary">{{ editingReleaseId ? t('common.save') : t('views.release.modal.create.submit') }}</button>
          </div>
        </form>
      </div>
    </div>

    <!-- add issue modal -->
    <div v-if="addIssueRelease" class="modal-overlay" :style="{ zIndex: addIssueZ }" @click.self="closeAddIssueModal">
      <div class="modal-content add-issue-modal">
        <div class="modal-header" v-drag-handle>
          <span class="modal-label">{{ t('views.release.modal.addIssue.title') }} — {{ releaseDisplayCode(addIssueRelease) }} {{ addIssueRelease.title }}</span>
          <div class="modal-header-actions">
            <button v-if="!issueStore.readOnly" class="btn btn-primary btn-sm" @click="openCreateForRelease">{{ t('views.issueListView.newIssue') }}</button>
            <button type="button" class="modal-close" :aria-label="t('common.close')" @click="closeAddIssueModal">
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
            </button>
          </div>
        </div>
        <div class="modal-body add-issue-body">
          <div class="add-issue-search">
            <input ref="addIssueSearchInput" v-model="addIssueKeyword" type="text" class="field" :placeholder="t('views.release.modal.addIssue.searchPlaceholder')" />
            <label class="add-issue-toggle">
              <input type="checkbox" v-model="addIssueIncludeOther" /> {{ t('views.release.modal.addIssue.includeOther') }}
            </label>
          </div>
          <div class="add-issue-list">
            <LoadingInline v-if="addIssueLoading" block :label="t('views.release.modal.addIssue.loading')" />
            <div v-else-if="!addIssueResults.length" class="ui-empty add-issue-empty">{{ t('views.release.modal.addIssue.empty') }}</div>
            <div v-for="issue in addIssueResults" :key="issue.id" class="add-issue-row" @click="addIssueToRelease(issue)">
              <span class="ir-code">{{ issue.code }}</span>
              <span class="ir-title">{{ issue.title }}</span>
              <span class="pill pill-sm" :style="typeHexMap[issue.type] ? { background: typeHexMap[issue.type] + '18', color: typeHexMap[issue.type] } : {}"><svg class="pill-cat-icon" viewBox="0 0 24 24" v-html="typeIcon(issue.type)"></svg>{{ typeLabelMap[issue.type] }}</span>
              <span class="pill pill-sm" :class="statusToneMap[issue.status]"><svg class="pill-cat-icon" viewBox="0 0 24 24" :style="{ color: statusHexMap[issue.status] || '' }" v-html="statusCatIcon(issue.status)"></svg>{{ statusLabelMap[issue.status] }}</span>
              <span v-if="issue.releaseId" class="add-issue-release-tag" :title="releaseLabel(issue.releaseId)">{{ releaseLabel(issue.releaseId) }}</span>
              <button v-if="canEditRow(issue)" class="btn-add-row" @click.stop="addIssueToRelease(issue)" :title="t('views.release.modal.addIssue.addTitle')">
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('plus')"></svg>
              </button>
            </div>
          </div>
          <div v-if="addIssueTotal > 0" class="add-issue-pager">
            <span class="add-issue-total">{{ t('views.release.modal.addIssue.totalLabel', { n: addIssueTotal }) }}</span>
            <div class="add-issue-pager-btns">
              <button class="pg-btn" :disabled="addIssuePage <= 1 || addIssueLoading" @click="goAddIssuePage(addIssuePage - 1)">{{ t('common.prev') }}</button>
              <span class="pg-info">{{ addIssuePage }} / {{ addIssueTotalPages }}</span>
              <button class="pg-btn" :disabled="addIssuePage >= addIssueTotalPages || addIssueLoading" @click="goAddIssuePage(addIssuePage + 1)">{{ t('common.next') }}</button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- history modal -->
    <div v-if="historyRelease" class="modal-overlay" :style="{ zIndex: historyZ }" @click.self="closeHistory">
      <div class="modal-content history-modal">
        <div class="modal-header">
          <span class="modal-label">{{ t('views.release.modal.history.title') }} — {{ releaseDisplayCode(historyRelease) }} {{ historyRelease.title }}</span>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="closeHistory">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
          </button>
        </div>
        <div class="modal-body history-body">
          <div v-if="!historyEntries.length" class="ui-empty history-empty">{{ t('views.release.modal.history.empty') }}</div>
          <ul v-else class="history-list">
            <li v-for="entry in historyEntries" :key="entry.id" class="history-item">
              <div class="history-head">
                <span class="history-type">{{ historyEventLabel(entry) }}</span>
                <span class="history-meta">
                  <span class="history-user">{{ entry.user || t('views.release.modal.history.anonymous') }}</span>
                  <span class="history-sep">·</span>
                  <span class="history-time">{{ formatHistoryDateTime(entry.timestamp) }}</span>
                </span>
              </div>
              <ul v-if="entry.type === 'updated' && entry.diffs && entry.diffs.length" class="history-diffs">
                <li v-for="(d, idx) in entry.diffs" :key="idx">{{ historyDiffLine(d) }}</li>
              </ul>
            </li>
          </ul>
        </div>
      </div>
    </div>

    <!-- status dropdown -->
    <HeaderFilter
      headless
      :anchor="menuAnchor"
      :open="!!menuOpen"
      :model-value="currentMenuStatus"
      :options="statusFilterOptions"
      :search-placeholder="t('views.headerFilter.searchPlaceholder')"
      @update:model-value="(v) => setStatus(menuOpen!, v as IssueStatus)"
      @update:open="(v) => { if (!v) menuOpen = null }"
    >
      <template #item="{ opt }">
        <span
          class="pill"
          :style="(opt.color || statusHexMap[opt.value as IssueStatus]) ? { background: (opt.color || statusHexMap[opt.value as IssueStatus]) + '18', color: (opt.color || statusHexMap[opt.value as IssueStatus]) } : {}"
        >
          <svg class="pill-cat-icon" viewBox="0 0 24 24" :style="{ color: statusHexMap[opt.value as IssueStatus] || '' }" v-html="statusCatIcon(opt.value as string)"></svg>
          {{ opt.label }}
        </span>
      </template>
    </HeaderFilter>

    <!-- create new issue (auto-linked to current release) -->
    <IssueRegisterModal
      v-if="createForRelease"
      :default-project-id="createForRelease.projectId"
      :default-release-id="createForRelease.id"
      @close="closeCreateForRelease"
      @save="closeCreateForRelease"
    />

    <!-- issue detail modal -->
    <IssueDetailModal v-if="selectedIssue" :issue="selectedIssue" :read-only="issueStore.readOnly" @close="selectedIssue = null" @switch-issue="(i) => selectedIssue = i" @filter-tag="(tag) => router.push(issueStore.readOnly ? { path: issueStore.publicBasePath, query: { tag } } : { path: '/issues', query: { tag } })" />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, reactive, watch, onMounted, onUnmounted, nextTick, defineAsyncComponent } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { useIssueStore } from '@/stores/issueStore'
import { useOrgStore } from '@/stores/orgStore'
import type { Issue, Release, ReleaseHistoryEntry } from '@/types/issue'
import { get, patch } from '@/api/client'
import { agentCan } from '@/stores/agentTargetStore'
import { statusLabelMap, statusHexMap, statusToneMap, priorityLabelMap, priorityToneMap, typeLabelMap, typeToneMap, formatShortDate, getStatusCategory, statusCategories, priorityIcon, countOpenStatusMap, statusCatIcon, typeIcon, typeHexMap, categoryIcon, resolutionLabelMap, resolutionHexMap } from '@/utils/issue'
import { navIcon, actionIcon } from '@/utils/uiIcons'
import HeaderFilter from '@/components/HeaderFilter.vue'
import ProjectPicker from '@/components/ProjectPicker.vue'
import DateField from '@/components/DateField.vue'
import StatusCategoryFilter from '@/components/StatusCategoryFilter.vue'
import AssigneeFilter from '@/components/AssigneeFilter.vue'
import type { IssueStatus } from '@/types/issue'
import IssueDetailModal from '@/components/IssueDetailModal.vue'
import { useOpenIssue } from '@/composables/useOpenIssue'
import { useToggleModalDismiss } from '@/composables/useModalDismiss'
const IssueRegisterModal = defineAsyncComponent(() => import('@/components/IssueRegisterModal.vue'))
import LoadingInline from '@/components/LoadingInline.vue'
import Skeleton from '@/components/Skeleton.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import { scanIssueStages, type IssueStage } from '@/utils/localAgent'
import { formatDate as formatLocaleDate } from '@/i18n/format'
import { useDialog } from '@/stores/dialogStore'
import { useIssuePermission } from '@/composables/useIssuePermission'

const { t } = useI18n()
const dialog = useDialog()
const issueStore = useIssueStore()
const route = useRoute()
const router = useRouter()
const orgStore = useOrgStore()

// Readiness flag for teleporting into the header project slot (.header-project-slot) — only
// teleport once the target exists in the DOM. Landing on /releases directly via refresh can leave
// the shell's slot missing, and Teleport would then mount against a null target and crash.
const headerSlotReady = ref(false)
onMounted(async () => {
  for (let i = 0; i < 10; i++) {
    if (typeof document !== 'undefined' && document.querySelector('.header-project-slot')) break
    await nextTick()
  }
  headerSlotReady.value = true
})

const tab = ref<'planned' | 'in_progress' | 'released'>('planned')
const filterProject = ref('')
const projOpenCount = (pid: string) => countOpenStatusMap(issueStore.dashboardStats?.byProjectStatus?.[pid])
const allProjOpenCount = computed(() => {
  const by = issueStore.dashboardStats?.byProjectStatus || {}
  const visible = new Set(issueStore.userProjects.map(p => p.id))
  let s = 0
  for (const pid of Object.keys(by)) if (visible.has(pid)) s += countOpenStatusMap((by as any)[pid])
  return s
})
const projectTabCounts = computed<Record<string, number>>(() => {
  const out: Record<string, number> = { '': allProjOpenCount.value }
  for (const p of issueStore.userProjects) out[p.id] = projOpenCount(p.id)
  return out
})
const releaseSearch = ref('')
const filterStatusCategoryByRelease = reactive<Record<string, string[]>>({})
const statusCatOpenMap = reactive<Record<string, boolean>>({})
// Column filters mirror the issue list — per release card, since each card has its own table header.
const filterTypeByRelease = reactive<Record<string, string[]>>({})
const typeFilterOpenMap = reactive<Record<string, boolean>>({})
const filterAssigneeByRelease = reactive<Record<string, string[]>>({})
const assigneeFilterOpenMap = reactive<Record<string, boolean>>({})
const typeFilterOptions = computed(() => issueStore.typeOptions.map(ty => ({ value: ty, label: typeLabelMap[ty] || ty, tone: typeToneMap[ty] })))
// Column sorting, per release card like the filters above. Sorting is client-side: the card already
// holds its whole linked-issue list.
const sortByRelease = reactive<Record<string, { key: string; dir: 'asc' | 'desc' }>>({})
const SORT_DESC_FIRST = new Set(['startDate', 'endDate'])
const getSort = (releaseId: string) => sortByRelease[releaseId] || { key: '', dir: 'asc' as const }
const toggleSort = (releaseId: string, key: string) => {
  const cur = getSort(releaseId)
  sortByRelease[releaseId] = cur.key === key
    ? { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' }
    : { key, dir: SORT_DESC_FIRST.has(key) ? 'desc' : 'asc' }
}
// Comparators mirror the issue list exactly (IssueListView's client sort): priority by its fixed
// rank, code natural-compared, assignee by name, everything else by raw value.
const PRIORITY_RANK: Record<string, number> = { urgent: 0, critical: 1, high: 2, medium: 3, low: 4 }
const naturalCompare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
const sortIssues = (releaseId: string, items: Issue[]): Issue[] => {
  const { key, dir } = getSort(releaseId)
  if (!key) return items
  const sign = dir === 'asc' ? 1 : -1
  return [...items].sort((a, b) => {
    if (key === 'priority') return ((PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9)) * sign
    let va = (a as any)[key] ?? '', vb = (b as any)[key] ?? ''
    if (key === 'assigneeId') {
      va = issueStore.getAssigneeName(a.assigneeId)
      vb = issueStore.getAssigneeName(b.assigneeId)
    }
    if (key === 'code') return naturalCompare(String(va), String(vb)) * sign
    return String(va).localeCompare(String(vb)) * sign
  })
}

// Same order as every other user picker: unassigned, me, my teammates, then others by name
// (getAssigneesForProject applies the shared order).
const assigneeFilterOptions = (projectId: string) => [
  { value: '__none__', label: t('views.issueListView.unassigned') },
  ...issueStore.getAssigneesForProject(projectId).map((a: any) => ({ value: a.id, label: a.name, teamId: a.teamId })),
]
// Only one column dropdown is open at a time, across every card.
const openColumnMenu = (map: Record<string, boolean>, releaseId: string, open: boolean) => {
  closeColumnFilterMenus()
  if (open) map[releaseId] = true
}
const categoryToneMap: Record<string, string> = { 'todo': 'neutral', 'doing': 'primary', 'done': 'success' }
const categoryFilterOptions = computed(() => statusCategories.map(c => ({ value: c, label: c, tone: categoryToneMap[c] || 'neutral' })))
const isStatusPassing = (releaseId: string, s: string) => {
  const cats = filterStatusCategoryByRelease[releaseId]
  if (cats && cats.length && !cats.includes(getStatusCategory(s))) return false
  return true
}
// Toolbar chips, like the issue list: "my issues" (assignee = me) and the status categories.
// They combine with each other and with the per-card column filters.
const filterMine = ref(false)
const filterStatusCategory = ref<string[]>([])
const allStatusCategories = computed(() => {
  const cats = new Set<string>()
  for (const st of issueStore.statusOptions) {
    const cat = getStatusCategory(st)
    if (cat) cats.add(cat)
  }
  return (statusCategories as readonly string[]).filter(c => cats.has(c))
})
const isCatActive = (cat: string) => filterStatusCategory.value.includes(cat)
const toggleCatChip = (cat: string) => {
  filterStatusCategory.value = isCatActive(cat)
    ? filterStatusCategory.value.filter(c => c !== cat)
    : [...filterStatusCategory.value, cat]
}

// Status + type + assignee, as the issue list's column filters combine.
const isIssuePassing = (releaseId: string, issue: Issue) => {
  if (filterMine.value && issue.assigneeId !== issueStore.currentAssignee?.id) return false
  if (filterStatusCategory.value.length && !filterStatusCategory.value.includes(getStatusCategory(issue.status))) return false
  if (!isStatusPassing(releaseId, issue.status)) return false
  const types = filterTypeByRelease[releaseId]
  if (types && types.length && !types.includes(issue.type)) return false
  const assignees = filterAssigneeByRelease[releaseId]
  if (assignees && assignees.length && !assignees.includes(issue.assigneeId || '__none__')) return false
  return true
}
const closeColumnFilterMenus = () => {
  for (const key of Object.keys(statusCatOpenMap)) statusCatOpenMap[key] = false
  for (const key of Object.keys(typeFilterOpenMap)) typeFilterOpenMap[key] = false
  for (const key of Object.keys(assigneeFilterOpenMap)) assigneeFilterOpenMap[key] = false
}
// 해결상태 (resolution) column — hidden when the org configured no options, and exempt for CRM
// projects, mirroring the required-on-done rule in the api.
const showResolutionCol = computed(() => issueStore.resolutionOptions.length > 0)
const isCrmRelease = (release: any) => issueStore.getProjectById(release.projectId)?.template === 'crm'
// Linked issues with no resolution. The release cannot be completed while this is non-zero — the
// api refuses too, this only keeps the button from looking available.
const unresolvedCount = (release: any) => {
  if (!showResolutionCol.value || isCrmRelease(release)) return 0
  // Top-level issues only, matching the api gate: a sub-issue inherits its parent's resolution.
  return getLinkedIssues(release.id).filter(i => !i.parentId && !i.resolution).length
}

const showCreate = ref(false)
const selectedIssue = ref<Issue | null>(null)
// Page view mode navigates to the dedicated page; otherwise the usual modal.
const openIssue = useOpenIssue((i) => { selectedIssue.value = i })

// ── URL query ↔ filter sync ──
let syncingFromUrl = false

const buildQuery = () => {
  const q: Record<string, string> = {}
  if (tab.value !== 'planned') q.tab = tab.value
  if (filterProject.value) q.project = filterProject.value
  return q
}

const highlightReleaseId = ref('')
const copiedReleaseId = ref('')
const shareMenuOpen = ref<string>('')
const toggleShareMenu = (id: string) => { shareMenuOpen.value = shareMenuOpen.value === id ? '' : id }
const closeShareMenu = () => { shareMenuOpen.value = '' }
const releasePrefix = (release: any) => issueStore.getProjectById(release.projectId)?.prefix || ''
const releaseDisplayCode = (release: any) => {
  const prefix = releasePrefix(release)
  return prefix ? `${prefix}/${release.code}` : release.code
}
const codeCopiedId = ref('')
const copyReleaseCode = (release: any) => {
  navigator.clipboard.writeText(releaseDisplayCode(release)).then(() => {
    codeCopiedId.value = release.id
    setTimeout(() => { if (codeCopiedId.value === release.id) codeCopiedId.value = '' }, 2000)
  })
}
const releaseShareUrl = (release: any) => {
  const prefix = releasePrefix(release)
  const code = encodeURIComponent(release.code)
  const slug = orgStore.activeSlug
  const base = slug ? `${window.location.origin}/${slug}` : window.location.origin
  return prefix
    ? `${base}/release/${encodeURIComponent(prefix)}/${code}`
    : `${base}/release/${code}`
}
const formatReleaseDateTime = (d: string) => {
  if (!d) return ''
  const date = new Date(d)
  if (isNaN(date.getTime())) return ''
  const days = [t('time.day.sun'), t('time.day.mon'), t('time.day.tue'), t('time.day.wed'), t('time.day.thu'), t('time.day.fri'), t('time.day.sat')]
  const yyyy = date.getFullYear()
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  const day = days[date.getDay()]
  const hh = String(date.getHours()).padStart(2, '0')
  const mi = String(date.getMinutes()).padStart(2, '0')
  return `${yyyy}.${mm}.${dd}(${day}) ${hh}:${mi}`
}
const copyReleaseSummary = async (release: any) => {
  shareMenuOpen.value = ''
  const url = releaseShareUrl(release)
  const issues = getLinkedIssues(release.id)
  const dateTime = formatReleaseDateTime(release.scheduledDate)
  const lines: string[] = []
  lines.push(`· ${t('views.release.export.dateTime')} : ${dateTime}`)
  lines.push(`· ${t('views.release.export.version')} : ${releaseDisplayCode(release)} ${release.title}`)
  lines.push(`· ${t('views.release.export.link')} : ${url}`)
  lines.push(`· ${t('views.release.export.listHeader')}`)
  for (const i of issues) lines.push(`  [${i.code}] - ${i.title}`)
  try {
    await navigator.clipboard.writeText(lines.join('\n'))
    copiedReleaseId.value = release.id
    setTimeout(() => { if (copiedReleaseId.value === release.id) copiedReleaseId.value = '' }, 1500)
  } catch { /* ignore */ }
}

const applyUrlFilters = () => {
  syncingFromUrl = true
  const q = route.query
  if (q.tab === 'released' || q.tab === 'in_progress') tab.value = q.tab
  if (q.project) filterProject.value = q.project as string
  // /release/:prefix/:code → ?releasePrefix=&release=, legacy /release/:code → ?release= only
  if (q.release) {
    const code = String(q.release)
    const prefix = q.releasePrefix ? String(q.releasePrefix) : ''
    // Apply the search filter immediately even before the store loads, to prevent other releases from
    // showing. With a prefix, search the full display code (FON/260811_001) — the bare code is shared
    // across projects and would also match TRE/260811_001.
    releaseSearch.value = prefix ? `${prefix}/${code}` : code
    let target: any = null
    if (prefix) {
      target = issueStore.releases.find(r => r.code === code && issueStore.getProjectById(r.projectId)?.prefix === prefix) || null
    } else {
      const matches = issueStore.releases.filter(r => r.code === code)
      target = matches.length === 1 ? matches[0] : null // multiple matches: do not auto-enter
    }
    if (target) {
      tab.value = target.status === 'released' ? 'released' : target.status === 'in_progress' ? 'in_progress' : 'planned'
      highlightReleaseId.value = target.id
      nextTick(() => {
        const el = document.getElementById(`release-${target.id}`)
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
        setTimeout(() => { highlightReleaseId.value = '' }, 2400)
      })
    }
  }
  nextTick(() => { syncingFromUrl = false })
}

// reinforce short URL entry handling even after teamReleases loads asynchronously
watch(() => issueStore.releases.length, () => {
  if (route.query.release && !highlightReleaseId.value) applyUrlFilters()
})

const copyReleaseLink = async (release: any) => {
  shareMenuOpen.value = ''
  const url = releaseShareUrl(release)
  try {
    await navigator.clipboard.writeText(url)
    copiedReleaseId.value = release.id
    setTimeout(() => { if (copiedReleaseId.value === release.id) copiedReleaseId.value = '' }, 1500)
  } catch { /* ignore */ }
}

// ── change history modal ──
const historyRelease = ref<Release | null>(null)
const openHistory = async (release: Release) => {
  historyRelease.value = release
  try {
    // Fetch just this one release — viewing history shouldn't refetch every release in the project
    // (which would re-render everything).
    const found = await get<any>(`/manage/releases/${release.projectId}/${release.id}`)
    if (!found) return
    const history: ReleaseHistoryEntry[] = Array.isArray(found.history) ? found.history : []
    if (historyRelease.value && historyRelease.value.id === release.id) {
      historyRelease.value = { ...historyRelease.value, history }
    }
    const idx = issueStore.releases.findIndex(x => x.id === release.id)
    if (idx !== -1) issueStore.releases[idx]!.history = history
  } catch { /* ignore */ }
}
const closeHistory = () => { historyRelease.value = null }
const historyEntries = computed<ReleaseHistoryEntry[]>(() => {
  const list = historyRelease.value?.history || []
  return [...list].sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''))
})
const formatHistoryDateTime = (iso: string) => {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return formatLocaleDate(d, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}
const formatHistoryDateValue = (v: string) => {
  if (!v) return '∅'
  const d = new Date(v)
  if (isNaN(d.getTime())) return v
  return formatLocaleDate(d, { year: 'numeric', month: 'short', day: 'numeric' })
}
const historyEventLabel = (entry: ReleaseHistoryEntry) => {
  if (entry.type === 'issue_linked') {
    return entry.issueCode
      ? t('views.release.modal.history.event.issue_linked', { code: entry.issueCode, title: entry.issueTitle || '' })
      : t('views.release.modal.history.event.issue_linked_noinfo')
  }
  if (entry.type === 'issue_unlinked') {
    return entry.issueCode
      ? t('views.release.modal.history.event.issue_unlinked', { code: entry.issueCode, title: entry.issueTitle || '' })
      : t('views.release.modal.history.event.issue_unlinked_noinfo')
  }
  return t(`views.release.modal.history.event.${entry.type}`)
}
const historyDiffLine = (d: { field: string; before: string; after: string }) => {
  const field = t(`views.release.modal.history.field.${d.field}`)
  const fmt = d.field === 'scheduledDate' ? formatHistoryDateValue : (v: string) => v || '∅'
  return t('views.release.modal.history.diffLine', { field, before: fmt(d.before), after: fmt(d.after) })
}

const syncFiltersToUrl = () => {
  if (syncingFromUrl) return
  router.replace({ query: buildQuery() })
}

watch([tab, filterProject], syncFiltersToUrl)

// detect URL query changes (back navigation etc.)
watch(() => route.query, () => { applyUrlFilters() })

// close popup on back navigation
watch(selectedIssue, (val, old) => { if (val && !old) history.pushState({ modal: true }, '') })
const onPopState = () => { if (selectedIssue.value) { selectedIssue.value = null } }
// ESC is handled by each modal itself through modalStack (see useToggleModalDismiss and
// IssueDetailModal below).
// Filters live in sessionStorage, not just in component state: opening an issue navigates away in
// page view mode, and coming back used to drop every filter. Restore runs before applyUrlFilters so
// a release deep link still wins over the restored search text.
const FILTER_STATE_KEY = 'release-view-filters'
const restoreFilterState = () => {
  try {
    const raw = sessionStorage.getItem(FILTER_STATE_KEY)
    if (!raw) return
    const st = JSON.parse(raw)
    if (typeof st.search === 'string') releaseSearch.value = st.search
    if (typeof st.mine === 'boolean') filterMine.value = st.mine
    if (Array.isArray(st.cats)) filterStatusCategory.value = st.cats
    for (const [k, v] of Object.entries(st.type || {})) filterTypeByRelease[k] = v as string[]
    for (const [k, v] of Object.entries(st.assignee || {})) filterAssigneeByRelease[k] = v as string[]
    for (const [k, v] of Object.entries(st.statusCat || {})) filterStatusCategoryByRelease[k] = v as string[]
    for (const [k, v] of Object.entries(st.sort || {})) sortByRelease[k] = v as { key: string; dir: 'asc' | 'desc' }
  } catch { /* ignore */ }
}
const persistFilterState = () => {
  try {
    sessionStorage.setItem(FILTER_STATE_KEY, JSON.stringify({
      search: releaseSearch.value,
      mine: filterMine.value,
      cats: filterStatusCategory.value,
      type: filterTypeByRelease,
      assignee: filterAssigneeByRelease,
      statusCat: filterStatusCategoryByRelease,
      sort: sortByRelease,
    }))
  } catch { /* ignore */ }
}
watch(
  [releaseSearch, filterMine, filterStatusCategory, filterTypeByRelease, filterAssigneeByRelease, filterStatusCategoryByRelease, sortByRelease],
  persistFilterState,
  { deep: true }
)

onMounted(() => {
  window.addEventListener('popstate', onPopState)
  document.addEventListener('click', closeColumnFilterMenus)
  document.addEventListener('click', closeShareMenu)
  restoreFilterState()
  applyUrlFilters()
})
onUnmounted(() => {
  window.removeEventListener('popstate', onPopState)
  document.removeEventListener('click', closeColumnFilterMenus)
  document.removeEventListener('click', closeShareMenu)
})

// ── status dropdown (HeaderFilter headless handles overlay, positioning, search) ──
const menuOpen = ref<string | null>(null)
const menuAnchor = ref<HTMLElement | null>(null)
const statusFilterOptions = computed(() =>
  issueStore.statusOptions.map((s) => ({
    value: s,
    label: statusLabelMap[s] || s,
    color: statusHexMap[s] || '',
  }))
)
const { canEditIssue } = useIssuePermission()
// Status change / release link-unlink edit the issue — public mode or no edit rights hides them (IST-72).
const canEditRow = (issue: Issue) => !issueStore.readOnly && canEditIssue(issue)
const toggleMenu = (issueId: string, event: MouseEvent) => {
  if (menuOpen.value === issueId) { menuOpen.value = null; return }
  menuAnchor.value = event.currentTarget as HTMLElement
  menuOpen.value = issueId
}
const setStatus = (id: string, s: IssueStatus) => { issueStore.updateIssue(id, { status: s }); menuOpen.value = null }

const onWinKey = (e: KeyboardEvent) => { if (e.key === 'Escape') menuOpen.value = null }
watch(menuOpen, (open) => {
  if (open) {
    window.addEventListener('keydown', onWinKey)
  } else {
    menuAnchor.value = null
    window.removeEventListener('keydown', onWinKey)
  }
})
const currentMenuStatus = computed(() => {
  const id = menuOpen.value
  if (!id) return ''
  const it = issueStore.issues.find(i => i.id === id)
  return it?.status || ''
})

const form = ref({ projectId: '', code: '', title: '', scheduledDate: '', isPublic: false })

const filteredReleases = computed(() => {
  let list = issueStore.releases.slice()
  // Signed-in users follow the sidebar's project scope (userProjects = "my projects").
  // But when userProjects is empty — meaning the scope couldn't be derived, e.g. a master with
  // blanket access — we show the server's permission-filtered result as-is, to avoid the regression
  // where master + "mine" made everything disappear. In anonymous public mode the server has
  // already limited things to what's public.
  if (!issueStore.readOnly) {
    const ups = issueStore.userProjects
    if (ups.length) {
      const visible = new Set(ups.map(p => p.id))
      list = list.filter(r => visible.has(r.projectId))
    }
  }
  if (filterProject.value) list = list.filter(r => r.projectId === filterProject.value)
  const q = releaseSearch.value.trim().toLowerCase()
  if (q) list = list.filter(r => r.code.toLowerCase().includes(q) || releaseDisplayCode(r).toLowerCase().includes(q) || (r.title || '').toLowerCase().includes(q))
  return list
})
const plannedReleases = computed(() => filteredReleases.value.filter(r => r.status === 'planned').sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate)))
const inProgressReleases = computed(() => filteredReleases.value.filter(r => r.status === 'in_progress').sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate)))
const releasedReleases = computed(() => filteredReleases.value.filter(r => r.status === 'released').sort((a, b) => b.scheduledDate.localeCompare(a.scheduledDate)))

// The released tab keeps accumulating, so it pages on the client. Planned is small enough to show
// in full without paging.
const releasedPageSize = 10
const releasedPage = ref(1)
const releasedTotalPages = computed(() => Math.max(1, Math.ceil(releasedReleases.value.length / releasedPageSize)))
watch(releasedTotalPages, (tp) => { if (releasedPage.value > tp) releasedPage.value = tp })
watch([filterProject, releaseSearch], () => { releasedPage.value = 1 })
const cardsListEl = ref<HTMLElement | null>(null)
watch(releasedPage, () => { cardsListEl.value?.scrollTo({ top: 0, behavior: 'smooth' }) })
const pagedReleasedReleases = computed(() => {
  const start = (releasedPage.value - 1) * releasedPageSize
  return releasedReleases.value.slice(start, start + releasedPageSize)
})
const currentReleases = computed(() =>
  tab.value === 'planned' ? plannedReleases.value
    : tab.value === 'in_progress' ? inProgressReleases.value
      : pagedReleasedReleases.value)

// linked issues per release — lazy loading + server fetch
const linked = reactive<Record<string, { items: Issue[]; total: number; loading: boolean }>>({})
const loadLinked = async (releaseId: string) => {
  const cur = linked[releaseId] || { items: [], total: 0, loading: false }
  linked[releaseId] = { ...cur, loading: true }
  try {
    // includeSubIssues: sub-issues assigned to a different release than their parent still belong in
    // this release's list (the server excludes sub-issues by default).
    const res = await issueStore.searchIssuesPaged({ releaseId, includeSubIssues: 'true', pageSize: 200, page: 1, sortBy: 'priority', sortOrder: 'asc' })
    linked[releaseId] = { items: res.items as Issue[], total: res.total, loading: false }
    scheduleDevScan()
  } catch {
    linked[releaseId] = { ...(linked[releaseId] || { items: [], total: 0 }), loading: false }
  }
}
// Per-release collapse of the linked-issue table. Persisted so the same releases stay folded on the
// next visit; collapsed cards also skip their linked-issue fetch until expanded.
const COLLAPSE_KEY = 'release-collapsed'
const collapsedReleases = ref<Set<string>>(new Set(
  (() => { try { const raw = JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '[]'); return Array.isArray(raw) ? raw as string[] : [] } catch { return [] } })()
))
const persistCollapsed = () => {
  try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...collapsedReleases.value])) } catch { /* ignore */ }
}
const isCardCollapsed = (id: string) => collapsedReleases.value.has(id)
const toggleCardCollapse = (id: string) => {
  const next = new Set(collapsedReleases.value)
  if (next.has(id)) { next.delete(id); collapsedReleases.value = next; loadLinked(id) }
  else { next.add(id); collapsedReleases.value = next }
  persistCollapsed()
}

const reloadVisibleLinked = () => { for (const r of currentReleases.value) if (!isCardCollapsed(r.id)) loadLinked(r.id) }
watch(currentReleases, () => reloadVisibleLinked(), { deep: true })
watch(() => issueStore.issues.length, () => reloadVisibleLinked())
watch(() => issueStore.issueMutationCount, () => { reloadVisibleLinked(); issueStore.loadDashboardStats({ force: true }).catch(() => {}) })
onMounted(() => reloadVisibleLinked())

// Local dev stage per issue — scanned from the mapped git checkout, not the server. One batched
// call covers every issue currently listed; codes whose project has no local mapping come back
// missing and their cell stays blank.
//
// Asked of the execution target, not of the shell (RLY-5-28). `scanIssueStages` goes through
// `AgentTransport`, and the relay implements it — so a browser paired with the app can fill this
// column, and `isTauri()` was hiding it from exactly the case the relay exists for. The same
// question `useIssueProgress` asks for the same data.
const showDevCol = computed(() => agentCan('git'))
const devStages = reactive<Record<string, IssueStage>>({})
/** True from the moment codes appear until the scan covering them settles. Reading refs out of
 *  every mapped checkout is slow enough to matter, and the cell it fills has a blank state that
 *  means something else entirely. */
const devScanning = ref(false)
let devScanTimer: ReturnType<typeof setTimeout> | undefined
/** Guards against a scan that is already in flight clearing the flag a newer one just set. */
let devScanSeq = 0
const scheduleDevScan = () => {
  if (!showDevCol.value) return
  clearTimeout(devScanTimer)
  devScanning.value = true
  // Cards load one by one; wait for the burst to settle so all codes go in a single scan.
  devScanTimer = setTimeout(async () => {
    const seq = ++devScanSeq
    const codes = [...new Set(Object.values(linked).flatMap((l) => l.items.map((i) => i.code)))].filter(Boolean)
    if (!codes.length) { devScanning.value = false; return }
    try {
      for (const s of await scanIssueStages(codes)) devStages[s.code] = s
    } catch { /* no mapping / not a git checkout — cells stay blank */ }
    finally { if (seq === devScanSeq) devScanning.value = false }
  }, 250)
}
const devStageKey = (code: string): string => devStages[code]?.stage || ''
const devTooltip = (code: string): string => {
  const entry = devStages[code]
  if (!entry) return ''
  if (!entry.repos.length) return t('agent.devStatus.noBranches')
  return entry.repos
    .map((r) => {
      const stage = t('agent.devStatus.stage.' + r.stage)
      return `${r.name}: ${stage}${r.mergedDevelop ? ' (develop ✓)' : ''}`
    })
    .join('\n')
}
onUnmounted(() => clearTimeout(devScanTimer))

const getLinkedIssues = (releaseId: string): Issue[] => linked[releaseId]?.items || []
const getLinkedCount = (releaseId: string): number =>
  issueStore.dashboardStats?.byReleaseCount?.[releaseId] ?? linked[releaseId]?.total ?? 0

// Sub-issue display — behaves like the issue list: click the badge to expand, and sub-issues outside
// the server page are loaded once on first expand (merged into the store).
const expandedParents = ref<Set<string>>(new Set())
const loadedChildParents = ref<Set<string>>(new Set())
const getSubIssueCount = (parentId: string): number => {
  const issue = issueStore.getIssueById(parentId)
  if (issue && typeof issue.subIssueCount === 'number') return issue.subIssueCount
  return issueStore.getSubIssueCount(parentId)
}
const isExpanded = (id: string) => expandedParents.value.has(id)
const toggleExpand = async (issue: Issue) => {
  const id = issue.id
  const next = new Set(expandedParents.value)
  if (next.has(id)) {
    next.delete(id)
    expandedParents.value = next
    return
  }
  next.add(id)
  expandedParents.value = next
  if (!loadedChildParents.value.has(id)) {
    try {
      await issueStore.searchIssuesPaged({ parentId: id, includeSubIssues: 'true', pageSize: 100, page: 1 })
      loadedChildParents.value = new Set(loadedChildParents.value).add(id)
    } catch { /* on load failure, keep it expanded anyway */ }
  }
}
// Splice each expanded parent's sub-issues in right beneath it (skipping sub-issues already listed
// independently in this release, so nothing appears twice).
const getDisplayedIssues = (releaseId: string): Issue[] => {
  const all = getLinkedIssues(releaseId).filter(i => isIssuePassing(releaseId, i))
  const linkedIds = new Set(all.map(i => i.id))
  // A sub-issue whose parent is in this same release is only shown by expanding that parent, never
  // as a top-level row (avoids duplicates). If the parent isn't in this release — a different
  // release, or none — the sub-issue gets its own row.
  const items = sortIssues(releaseId, all.filter(i => !(i.parentId && linkedIds.has(i.parentId))))
  const present = new Set(items.map(i => i.id))
  const out: Issue[] = []
  for (const i of items) {
    out.push(i)
    if (expandedParents.value.has(i.id)) {
      for (const s of issueStore.getSubIssues(i.id)) {
        if (!present.has(s.id)) { out.push(s); present.add(s.id) }
      }
    }
  }
  return out
}
// Whether this is a spliced-in sub-issue row (not originally in this release's filtered list) —
// used to indent it.
const isSubRow = (releaseId: string, issue: Issue): boolean => {
  if (!issue.parentId) return false
  // If the parent is in this release's list, this row came from expanding it → indent.
  return getLinkedIssues(releaseId).some(i => i.id === issue.parentId && isIssuePassing(releaseId, i))
}

const formatDate = (d: string) => {
  if (!d) return t('views.release.scheduledTBD')
  const date = new Date(d)
  if (isNaN(date.getTime())) return t('views.release.scheduledTBD')
  return formatLocaleDate(date, { year: 'numeric', month: 'short', day: 'numeric' })
}

const createReleaseBusy = ref(false)
const releaseCompletingId = ref<string | null>(null)
const releaseDeletingId = ref<string | null>(null)
const unlinkBusyId = ref<string | null>(null)
const releaseCodeErrorMessage = (err: any): string | null => {
  switch (err?.errorCode) {
    case 'RELEASE_CODE_DUPLICATE': return t('views.release.errors.RELEASE_CODE_DUPLICATE')
    case 'RELEASE_CODE_INVALID': return t('views.release.errors.RELEASE_CODE_INVALID')
    case 'RELEASE_CODE_REQUIRED': return t('views.release.errors.RELEASE_CODE_REQUIRED')
    default: return null
  }
}

// One dialog serves add and edit: editingReleaseId=null creates, an id edits that release.
const editingReleaseId = ref<string | null>(null)
const openCreateRelease = () => {
  editingReleaseId.value = null
  // Auto-select when there's only one project (an active project tab takes precedence).
  const projs = issueStore.userProjects
  const defaultPid = filterProject.value || (projs.length === 1 ? projs[0]!.id : '')
  form.value = { projectId: defaultPid, code: '', title: '', scheduledDate: '', isPublic: false }
  showCreate.value = true
}
const openEditRelease = (r: any) => {
  editingReleaseId.value = r.id
  form.value = { projectId: r.projectId, code: r.code, title: r.title, scheduledDate: r.scheduledDate, isPublic: r.isPublic === true }
  showCreate.value = true
}
const submitRelease = async () => {
  if (!form.value.code || !form.value.title || !form.value.scheduledDate || createReleaseBusy.value) return
  if (!editingReleaseId.value && !form.value.projectId) {
    dialog.alert({ message: t('views.release.alerts.needProject') })
    return
  }
  createReleaseBusy.value = true
  try {
    if (editingReleaseId.value) {
      // Editing never changes projectId — moving a release between projects isn't supported.
      const r = issueStore.releases.find(x => x.id === editingReleaseId.value)
      if (!r) return
      const updates = { code: form.value.code, title: form.value.title, scheduledDate: form.value.scheduledDate, isPublic: form.value.isPublic }
      await patch(`/manage/releases/${r.projectId}/${r.id}`, updates)
      const idx = issueStore.releases.findIndex(x => x.id === r.id)
      if (idx !== -1) issueStore.releases[idx] = { ...issueStore.releases[idx]!, ...updates }
    } else {
      await issueStore.addRelease({ code: form.value.code, title: form.value.title, projectId: form.value.projectId, scheduledDate: form.value.scheduledDate, status: 'planned', isPublic: form.value.isPublic })
    }
    form.value = { projectId: '', code: '', title: '', scheduledDate: '', isPublic: false }
    editingReleaseId.value = null
    showCreate.value = false
  } catch (err: any) {
    const msg = releaseCodeErrorMessage(err)
    if (msg) dialog.alert({ message: msg })
    else throw err
  } finally { createReleaseBusy.value = false }
}

const unlinkIssue = async (issue: Issue) => {
  if (unlinkBusyId.value) return
  if (!(await dialog.confirm({ message: t('views.release.alerts.unlinkConfirm', { title: issue.title }), danger: true }))) return
  unlinkBusyId.value = issue.id
  try { await issueStore.updateIssue(issue.id, { releaseId: '' } as any) }
  finally { unlinkBusyId.value = null }
}

const refreshing = ref(false)
const refresh = async () => {
  if (refreshing.value) return
  refreshing.value = true
  try {
    await issueStore.refreshMeta()
    reloadVisibleLinked()
    await issueStore.loadDashboardStats({ force: true })
  } catch (e) { console.error(e) }
  setTimeout(() => { refreshing.value = false }, 500)
}
// view:refresh event dispatched by the App.vue header refresh button → calls the local refresh handler.
const onViewRefresh = () => { refresh() }
onMounted(() => window.addEventListener('view:refresh', onViewRefresh))
onUnmounted(() => window.removeEventListener('view:refresh', onViewRefresh))
const doComplete = async (id: string) => {
  if (releaseCompletingId.value) return
  if (!(await dialog.confirm({ message: t('views.release.alerts.completeConfirm') }))) return
  releaseCompletingId.value = id
  // Surface the failure: the api refuses a release whose issues have no resolution
  // (RELEASE_RESOLUTION_REQUIRED), and without this the rejection is silent.
  try { await issueStore.completeRelease(id) }
  catch (e: any) { dialog.alert({ message: e?.message || String(e) }) }
  finally { releaseCompletingId.value = null }
}
// planned → in_progress. Deliberately not folded into the edit dialog: a deployment starting is
// an event worth its own verb, and the history reads as "started" rather than as a field edit.
const doStart = async (id: string) => {
  if (releaseCompletingId.value) return
  releaseCompletingId.value = id
  // Surface the failure: without this the rejection is silent and the button just looks dead.
  try { await issueStore.startRelease(id) }
  catch (e: any) { dialog.alert({ message: e?.message || String(e) }) }
  finally { releaseCompletingId.value = null }
}

// in_progress → planned. Starting never touched the issues, so only the release moves back — the
// same write as undoing a completion, hence the shared store call.
const doUnstart = async (id: string) => {
  if (releaseCompletingId.value) return
  releaseCompletingId.value = id
  try { await issueStore.uncompleteRelease(id) }
  catch (e: any) { dialog.alert({ message: e?.message || String(e) }) }
  finally { releaseCompletingId.value = null }
}
const doUncomplete = async (id: string) => {
  if (releaseCompletingId.value) return
  if (!(await dialog.confirm({ message: t('views.release.alerts.uncompleteConfirm') }))) return
  releaseCompletingId.value = id
  try { await issueStore.uncompleteRelease(id) }
  finally { releaseCompletingId.value = null }
}
const doDelete = async (id: string) => {
  if (releaseDeletingId.value) return
  if (!(await dialog.confirm({ message: t('views.release.alerts.deleteConfirm'), danger: true }))) return
  releaseDeletingId.value = id
  try { await issueStore.deleteRelease(id) }
  finally { releaseDeletingId.value = null }
}

watch([releaseSearch, plannedReleases, releasedReleases], ([q]) => {
  if (!q || !String(q).trim()) return
  if (tab.value === 'planned' && plannedReleases.value.length === 0 && releasedReleases.value.length > 0) tab.value = 'released'
  else if (tab.value === 'released' && releasedReleases.value.length === 0 && plannedReleases.value.length > 0) tab.value = 'planned'
})

// ── add issue modal ──
const addIssueRelease = ref<any | null>(null)
const addIssueKeyword = ref('')
const addIssueIncludeOther = ref(false)
const addIssueResults = ref<Issue[]>([])
const addIssueLoading = ref(false)
const addIssueSearchInput = ref<HTMLInputElement | null>(null)
const addIssuePage = ref(1)
const addIssueTotal = ref(0)
const addIssueTotalPages = ref(1)
const addIssuePageSize = 20
let addIssueSearchTimer: any = null

const releaseLabel = (id: string) => {
  const r = issueStore.releases.find(x => x.id === id)
  return r ? releaseDisplayCode(r) : ''
}

const searchAddIssue = async () => {
  if (!addIssueRelease.value) return
  addIssueLoading.value = true
  try {
    const params: any = {
      projectId: addIssueRelease.value.projectId,
      pageSize: addIssuePageSize,
      page: addIssuePage.value,
      sortBy: 'updatedAt',
      sortOrder: 'desc',
    }
    if (addIssueKeyword.value.trim()) params.keyword = addIssueKeyword.value.trim()
    if (!addIssueIncludeOther.value) params.releaseId = '__none__'
    const res: any = await issueStore.searchIssuesPaged(params)
    addIssueResults.value = (res.items as Issue[]).filter(i => i.releaseId !== addIssueRelease.value!.id)
    addIssueTotal.value = res.total || 0
    addIssueTotalPages.value = res.totalPages || 1
  } catch { addIssueResults.value = []; addIssueTotal.value = 0; addIssueTotalPages.value = 1 }
  addIssueLoading.value = false
}

const goAddIssuePage = (p: number) => {
  if (p < 1 || p > addIssueTotalPages.value) return
  addIssuePage.value = p
  searchAddIssue()
}

watch([addIssueKeyword, addIssueIncludeOther], () => {
  if (!addIssueRelease.value) return
  addIssuePage.value = 1
  if (addIssueSearchTimer) clearTimeout(addIssueSearchTimer)
  addIssueSearchTimer = setTimeout(searchAddIssue, 200)
})

const openAddIssueModal = (release: any) => {
  addIssueRelease.value = release
  addIssueKeyword.value = ''
  addIssueIncludeOther.value = false
  addIssueResults.value = []
  addIssuePage.value = 1
  addIssueTotal.value = 0
  addIssueTotalPages.value = 1
  searchAddIssue()
  nextTick(() => addIssueSearchInput.value?.focus())
}
const closeAddIssueModal = () => { addIssueRelease.value = null; addIssueResults.value = [] }

// ── Unified modal ESC/close handling (modalStack + dirty confirm) ──
// The release create form is an edit form, so it confirms when dirty. The add-issue and history
// modals only register (no editing). selectedIssue is handled by IssueDetailModal's own modalStack
// integration.
const createSnapshot = ref('')
watch(showCreate, (open) => { if (open) createSnapshot.value = JSON.stringify(form.value) })
const { requestClose: requestCloseCreate, zIndex: createZ } = useToggleModalDismiss(showCreate, {
  onClose: () => { showCreate.value = false },
  isDirty: () => showCreate.value && JSON.stringify(form.value) !== createSnapshot.value,
})
const addIssueOpen = computed(() => !!addIssueRelease.value)
const { zIndex: addIssueZ } = useToggleModalDismiss(addIssueOpen, { onClose: closeAddIssueModal })
const historyOpen = computed(() => !!historyRelease.value)
const { zIndex: historyZ } = useToggleModalDismiss(historyOpen, { onClose: closeHistory })

// create a new issue directly (auto-linked to current release)
const createForRelease = ref<any | null>(null)
const openCreateForRelease = () => { if (addIssueRelease.value) createForRelease.value = addIssueRelease.value }
const closeCreateForRelease = () => { createForRelease.value = null }

const addIssueToRelease = async (issue: Issue) => {
  if (!addIssueRelease.value || !canEditRow(issue)) return
  try {
    await issueStore.updateIssue(issue.id, { releaseId: addIssueRelease.value.id } as any, issue.projectId)
    addIssueResults.value = addIssueResults.value.filter(i => i.id !== issue.id)
  } catch (e) { console.error('Failed to add issue to release:', e) }
}
</script>

<style scoped lang="scss">
.release-wrap {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  gap: var(--space-4);
}

/* ── Tabs ── */
.tab-bar {
  display: flex;
  align-items: center;
  gap: 0;
  /* Wrap rather than squeeze — a narrow bar used to compress the chips until their labels broke
     one character per line. */
  flex-wrap: wrap;
  row-gap: var(--space-2);
  flex-shrink: 0;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  padding: 0 var(--space-4);

  .field-project {
    padding: 0 10px;
    height: 32px;
    width: 120px !important;
    flex: 0 0 120px;
    margin-right: var(--space-2);
    border: 1px solid var(--neutral-200);
    border-radius: var(--radius-md);
    background: var(--neutral-0);
    font-size: var(--text-sm);
    color: var(--neutral-800);
    outline: none;
    font: inherit;
  }

  .btn-primary { margin-left: auto; }
  .tab-spacer { flex: 1; }
}

.project-tab-bar {
  margin-bottom: var(--space-2);
  flex-wrap: nowrap;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;

  &::-webkit-scrollbar { display: none; }

  .tab { flex-shrink: 0; white-space: nowrap; }
}

.tab-flex { flex: 1; }
.tab-dot { width: 10px; height: 10px; border-radius: var(--radius-sm); flex-shrink: 0; }
.tab-icon { width: 14px; height: 14px; flex-shrink: 0; }

.tab {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: var(--space-3) var(--space-4);
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--neutral-500);
  border: none;
  background: none;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  transition: all .15s;
  font: inherit;
  flex-shrink: 0;
  white-space: nowrap;

  &:hover { color: var(--neutral-800); }

  &.active {
    color: var(--primary-600);
    border-bottom-color: var(--primary-500);

    .tab-count { background: var(--primary-50); color: var(--primary-600); }
  }
}

.tab-count {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  background: var(--neutral-100);
  padding: 0 6px;
  border-radius: var(--radius-full);
  color: var(--neutral-500);
}

.tab-spacer { flex: 1; }

.tab-bar-create-btn { margin-left: var(--space-3); }

.tab-bar-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

.search-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  margin-right: var(--space-2);

  .field-search {
    width: 170px;
    padding: 0 28px 0 10px;
    height: 32px;
    border: 1px solid var(--neutral-200);
    border-radius: var(--radius-md);
    background: var(--neutral-0);
    color: var(--neutral-800);
    font: inherit;
    font-size: var(--text-sm);
    outline: none;
    box-sizing: border-box;

    &:focus { border-color: var(--primary-400); box-shadow: 0 0 0 3px var(--primary-50); }
  }
}

.search-wrap + .tab-bar-create-btn,
.tab-bar-create-btn { height: 32px; box-sizing: border-box; padding-top: 0; padding-bottom: 0; }


/* ── toolbar chips (same look as the issue list) ── */
.cat-chip-row { display: inline-flex; flex-wrap: wrap; flex-shrink: 0; gap: var(--space-1) var(--space-3); align-items: center; margin-right: var(--space-3); }
.cat-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font: inherit;
  font-size: var(--text-xs);
  padding: 2px 0;
  border: none;
  background: none;
  color: var(--neutral-500);
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: color .1s;

  .cat-icon { width: 13px; height: 13px; flex-shrink: 0; }
  &:hover { color: var(--neutral-700); }
  &.cat-todo.active { color: var(--neutral-700); font-weight: 600; }
  &.cat-doing.active { color: var(--primary-600); font-weight: 600; }
  &.cat-done.active { color: var(--success-dark); font-weight: 600; }
  &.cat-mine.active { color: var(--primary-600); font-weight: 600; }
}

.ih-status-cell,
.ih-filter-cell { display: inline-flex; align-items: center; gap: 4px; position: relative; }

/* ── sortable column headers (same affordance as the issue list) ── */
.sortable {
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
  transition: color .1s;
  &:hover { color: var(--neutral-700); }
}
.sort-arrow { display: inline-flex; align-items: center; margin-left: 2px; color: var(--primary-500); }
.sort-arrow-svg {
  transition: transform .12s ease;
  &.is-desc { transform: rotate(180deg); }
}

.col-filter-btn {
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: none;
  color: var(--neutral-300);
  cursor: pointer;
  border-radius: 3px;
  transition: all .1s;
  padding: 0;

  &:hover,
  &.active { color: var(--primary-500); background: var(--primary-50); }
}

.col-filter-dropdown {
  position: absolute;
  top: 100%;
  left: 0;
  margin-top: 4px;
  min-width: 120px;
  max-height: 200px;
  overflow-y: auto;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-xl);
  padding: 3px;
  z-index: 100;
}

.col-filter-item {
  display: block;
  width: 100%;
  padding: 5px 10px;
  font-size: var(--text-xs);
  font-family: var(--font-mono);
  color: var(--neutral-700);
  border: none;
  background: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  text-align: left;

  &:hover { background: var(--neutral-50); }
  &.selected { background: var(--primary-50); color: var(--primary-600); font-weight: 600; }
  &.cat-todo:not(.selected) { color: var(--neutral-700); }
  &.cat-doing:not(.selected) { color: var(--primary-600); }
  &.cat-done:not(.selected) { color: var(--success-dark); }
}

.field-project:focus { border-color: var(--primary-400); box-shadow: 0 0 0 3px var(--primary-50); }

/* .btn / .btn-primary / .btn-ghost come from the global stylesheet (main.scss) */

/* ── Cards List (100% width, vertical) ── */
.cards-list { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: var(--space-4); }
.empty { padding: var(--space-10); }

.release-pager { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); flex-shrink: 0; padding: var(--space-1) 0; }
.release-pager-total { font-size: var(--text-xs); color: var(--neutral-500); }
.release-pager-btns { display: flex; align-items: center; gap: var(--space-2); }

/* ── Release Card ── */
.release-card {
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xs);
  container-type: inline-size;

  @container (max-width: 700px) {
    .card-header { flex-wrap: wrap; gap: var(--space-2); }
    .card-left { flex: 1 1 auto; }
    .card-right { flex: 1 0 100%; margin-left: 0; justify-content: flex-end; }
  }

  @container (max-width: 530px) {
    .card-right { flex-direction: column; align-items: stretch; gap: var(--space-2); }
    .card-center { justify-content: flex-start; }
    .card-actions { justify-content: flex-end; flex-wrap: wrap; }
  }
}

.release-card-highlight { box-shadow: 0 0 0 2px var(--primary-400), 0 4px 18px rgba(var(--primary-rgb), 0.18); transition: box-shadow .25s ease; }

.card-header { display: flex; align-items: center; flex-wrap: wrap; padding: var(--space-4) var(--space-5); gap: var(--space-4); border-bottom: 1px solid var(--neutral-50); }
.card-header:not(:has(+ .card-body)) { border-bottom: none; }
.card-left { display: flex; align-items: center; gap: var(--space-3); min-width: 240px; flex: 1 1 auto; }

.btn-collapse-sm {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  padding: 0;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  color: var(--neutral-500);
  cursor: pointer;
  transition: color .15s, background .15s, border-color .15s;

  svg { transition: transform .15s; }
  &.collapsed svg { transform: rotate(-90deg); }
  &:hover { color: var(--neutral-800); background: var(--neutral-50); border-color: var(--neutral-300); }
}
.card-code { font-family: var(--font-mono); font-size: var(--text-xs); color: var(--primary-500); font-weight: 600; flex-shrink: 0; }
.card-code-copy { position: relative; cursor: pointer; transition: color .1s; }
.card-code-copy:hover { color: var(--primary-600); }
.copy-tip { position: absolute; top: 100%; left: 50%; transform: translate(-50%, 4px); padding: 3px 8px; font-family: var(--font-sans); font-size: var(--text-xxs); font-weight: 500; color: var(--neutral-0); white-space: nowrap; pointer-events: none; background: var(--neutral-900); border-radius: var(--radius-sm); z-index: 100; }
.card-title { font-size: var(--text-md); font-weight: 600; color: var(--neutral-900); font-family: var(--font-display); white-space: normal; overflow-wrap: anywhere; margin: 0; }
.card-proj-badge { font-size: var(--text-xs); font-weight: 700; padding: 3px 10px; border-radius: var(--radius-full); border: 1px solid; flex-shrink: 0; }
.card-center { display: flex; align-items: center; gap: var(--space-3); flex-shrink: 0; }
.card-date { font-size: var(--text-xs); color: var(--neutral-500); }
.card-issue-count { font-size: var(--text-xs); color: var(--neutral-500); font-family: var(--font-mono); background: var(--neutral-50); padding: 2px 8px; border-radius: var(--radius-full); }
.card-actions { display: flex; gap: var(--space-1); flex-shrink: 0; }
.card-right { display: flex; align-items: center; gap: var(--space-3); margin-left: auto; flex-shrink: 0; }

.btn-start-sm {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  box-sizing: border-box;
  padding: 0 10px;
  border: 1px solid var(--neutral-200);
  background: var(--neutral-0);
  color: var(--neutral-600);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: all .1s;
  font-size: var(--text-xs);
  font-weight: 600;
  font-family: inherit;

  &:hover { background: var(--primary-50); border-color: var(--primary-200); color: var(--primary-600); }
  &:disabled { opacity: .6; cursor: default; }
}

.btn-complete-sm {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  box-sizing: border-box;
  padding: 0 10px;
  border: 1px solid var(--success-base);
  border-radius: var(--radius-md);
  background: var(--success-base);
  color: #fff;
  font-size: var(--text-xs);
  font-weight: 600;
  font: inherit;
  transition: all .1s;

  &:hover { background: var(--success-light); color: var(--success-dark); }
  &:disabled { opacity: .45; cursor: default; }
  &:disabled:hover { background: var(--success-base); color: #fff; }
}

.btn-add-issue-sm {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  box-sizing: border-box;
  padding: 0 10px;
  border: 1px solid var(--primary-200);
  background: var(--primary-50);
  color: var(--primary-600);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: all .1s;
  font-size: var(--text-xs);
  font-weight: 600;
  font-family: inherit;

  &:hover { background: var(--primary-500); border-color: var(--primary-500); color: #fff; }
}

.btn-uncomplete {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  box-sizing: border-box;
  padding: 0 10px;
  border: 1px solid var(--neutral-200);
  background: var(--neutral-0);
  color: var(--neutral-600);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: all .1s;
  font-size: var(--text-xs);
  font-weight: 600;
  font-family: inherit;

  &:hover { background: var(--warning-light); border-color: var(--warning-base); color: var(--warning-dark); }
}

.btn-unlink {
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: none;
  color: var(--neutral-300);
  border-radius: var(--radius-sm);
  transition: all .1s;
  cursor: pointer;

  &:hover { background: var(--danger-light); color: var(--danger-base); }
}

.release-public-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-sm);
  color: var(--neutral-700);
  cursor: pointer;
}
.release-public-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  margin-left: var(--space-2);
  border-radius: var(--radius-full);
  background: var(--success-50, #e6f7ec);
  color: var(--success-600, #1a7f4b);
  font-size: var(--text-xs);
  font-weight: 600;
}
.btn-public-sm {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--neutral-200);
  background: none;
  color: var(--neutral-500);
  border-radius: var(--radius-md);
  font-size: var(--text-xs);
  cursor: pointer;
  transition: all .1s;
}
.btn-public-sm:hover { border-color: var(--primary-300, var(--primary-200)); color: var(--primary-500); }
.btn-public-sm.on { background: var(--success-50, #e6f7ec); color: var(--success-600, #1a7f4b); border-color: transparent; }
.btn-public-sm:disabled { opacity: 0.5; cursor: default; }
.btn-edit-sm,
.btn-history-sm {
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: none;
  color: var(--neutral-400);
  border-radius: var(--radius-md);
  transition: all .1s;

  &:hover { background: var(--primary-50); color: var(--primary-500); }
}

.history-modal { max-width: 640px; width: 92vw; }
.history-body { max-height: 60vh; overflow-y: auto; padding: 12px 0; }
.history-empty { padding: 24px; }
.history-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.history-item { padding: 10px 14px; border: 1px solid var(--neutral-200); border-radius: var(--radius-md); background: var(--neutral-50); }
.history-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.history-type { font-weight: 600; color: var(--neutral-700); font-size: var(--text-sm); }
.history-meta { display: inline-flex; align-items: center; gap: 6px; color: var(--neutral-500); font-size: var(--text-xs); font-family: var(--font-mono); }
.history-sep { opacity: .6; }
.history-diffs { margin: 6px 0 0 0; padding: 0 0 0 14px; color: var(--neutral-500); font-size: var(--text-xs); font-family: var(--font-mono); }
.history-diffs li { padding: 1px 0; }

.btn-del-sm {
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: none;
  color: var(--neutral-400);
  border-radius: var(--radius-md);
  transition: all .1s;

  &:hover { background: var(--danger-light); color: var(--danger-base); }
}

.btn-share-sm {
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: none;
  color: var(--neutral-400);
  border-radius: var(--radius-md);
  transition: all .1s;
  cursor: pointer;

  &:hover { background: var(--primary-50); color: var(--primary-500); }
}

.share-dd {
  position: relative;
  display: inline-flex;
}

.share-dd-list {
  position: absolute;
  top: 100%;
  right: 0;
  margin-top: 4px;
  min-width: 140px;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-lg);
  padding: 4px;
  z-index: 200;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.share-dd-item {
  display: block;
  padding: 6px 10px;
  border: none;
  background: none;
  cursor: pointer;
  font: inherit;
  font-size: var(--text-xs);
  color: var(--neutral-700);
  text-align: left;
  border-radius: var(--radius-sm);
  white-space: nowrap;

  &:hover { background: var(--neutral-50); color: var(--neutral-900); }
}

/* ── Issue Table ── */
.card-body {
  padding: 0;
  overflow-x: auto;

  .issue-head { min-width: max-content; }
}

.no-issues { padding: var(--space-5); text-align: center; font-size: var(--text-sm); color: var(--neutral-500); }

.issue-head.has-dev-col,
.issue-row.has-dev-col {
  // Desktop app only — the local dev stage column sits between status and priority.
  //
  // Wider than the web grid through status/dev/priority: the cells centre their pill rather than
  // clipping it, so a label longer than its track spills into both neighbours. "Release ready"
  // and "Not started" are the widest things this row carries.
  grid-template-columns: 72px minmax(300px, 1fr) 68px 104px 108px 84px 110px 64px 64px 28px;
}

.issue-head.has-dev-col.has-res-col,
.issue-row.has-dev-col.has-res-col {
  grid-template-columns: 72px minmax(300px, 1fr) 68px 104px 92px 108px 84px 110px 64px 64px 28px;
}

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

.issue-head,
.issue-row {
  display: grid;
  grid-template-columns: 72px minmax(300px, 1fr) 68px 90px 72px 110px 64px 64px 28px;
  align-items: center;
  justify-items: center;
  text-align: center;
  padding: var(--space-2) var(--space-5);
}

.issue-head.has-res-col,
.issue-row.has-res-col {
  grid-template-columns: 72px minmax(300px, 1fr) 68px 90px 92px 72px 110px 64px 64px 28px;
}

.ir-res-empty { color: var(--neutral-300); }

/* Linked issues still missing a resolution — the release cannot be completed until it is gone. */
.card-warn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--warning-light);
  color: var(--warning-dark);
  font-size: var(--text-xs);
  font-weight: 600;
  white-space: nowrap;
}


.issue-row {
  border-bottom: 1px solid var(--neutral-50);
  cursor: pointer;
  transition: background .1s;
  font-size: var(--text-sm);

  &:last-child { border-bottom: none; }
  &:hover { background: var(--neutral-25); }
}

.ir-code { font-family: var(--font-mono); font-size: var(--text-xs); color: var(--neutral-500); }

.ir-title {
  font-size: var(--text-sm);
  color: var(--neutral-900);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  display: block;
}

.ih-title { min-width: 240px; overflow: hidden; text-align: left; justify-self: stretch; display: flex; align-items: center; }

.sub-row-icon { flex-shrink: 0; color: var(--neutral-400); margin-right: 4px; }
.is-sub-row .ih-title { padding-left: 22px; }
.is-sub-row .mobile-issue-top { padding-left: 16px; }
.is-sub-row .ir-title { color: var(--neutral-600); }
.sub-inline-badge {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-family: var(--font-mono);
  font-size: var(--text-xxs);
  color: var(--neutral-500);
  flex-shrink: 0;
  margin-left: 6px;
  cursor: pointer;
  background: none;
  border: none;
  padding: 1px 4px;
  border-radius: var(--radius-sm);
  transition: all .1s;
}
.sub-inline-badge:hover,
.sub-inline-badge.expanded {
  color: var(--primary-500);
  background: var(--primary-50);
}

.ih-assignee { display: flex; align-items: center; gap: 6px; justify-self: center; }
.avatar-xs { width: 20px; height: 20px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: var(--text-xxs); font-weight: 600; color: #fff; flex-shrink: 0; }
.ir-assignee-name { font-size: var(--text-xs); color: var(--neutral-700); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ir-date { font-size: var(--text-xs); color: var(--neutral-500); }

.ih-status,
.ih-priority { text-align: center; }

.pill {
  /* Tone/shared properties defined in the global .pill in main.scss. Overrides only here. */
  gap: 4px;
  border: none;
  &:hover { filter: brightness(.95); }
}

/* ── Modal ── */
.modal-overlay {
  backdrop-filter: blur(4px);
  padding: var(--space-8);
}

.modal-content {
  background: var(--neutral-0);
  border-radius: var(--radius-xl);
  width: 100%;
  max-width: 440px;
  box-shadow: var(--shadow-xl);
  border: 1px solid var(--neutral-100);
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-3) var(--space-5);
  border-bottom: 1px solid var(--neutral-50);
}

.modal-label { font-size: var(--text-sm); font-weight: 500; color: var(--neutral-500); }
.modal-header-actions { display: flex; align-items: center; gap: var(--space-2); }

.modal-body { padding: var(--space-5); }
.form-group { margin-bottom: var(--space-4); }
.form-label { display: block; font-size: var(--text-xs); font-weight: 500; color: var(--neutral-600); margin-bottom: var(--space-1); }

.field {
  width: 100%;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  font: inherit;
  font-size: var(--text-sm);
  line-height: 1.2;
  color: var(--neutral-900);
  background: var(--neutral-0);
  outline: none;

  &:focus { border-color: var(--primary-400); box-shadow: 0 0 0 3px var(--primary-50); }
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
  margin: 0 calc(var(--space-5) * -1) calc(var(--space-5) * -1);
  padding: var(--space-3) var(--space-4);
  background: var(--neutral-25);
  border-top: 1px solid var(--neutral-100);
  border-radius: 0 0 var(--radius-xl) var(--radius-xl);
}

.add-issue-modal { max-width: 720px; max-height: 80vh; display: flex; flex-direction: column; }

.add-issue-body { display: flex; flex-direction: column; gap: var(--space-3); flex: 1; min-height: 0; }

.add-issue-search {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  flex-shrink: 0;

  .field { flex: 1; }
}

.add-issue-toggle { display: inline-flex; align-items: center; gap: 4px; font-size: var(--text-xs); color: var(--neutral-600); white-space: nowrap; cursor: pointer; }
.add-issue-list { flex: 1; overflow-y: auto; border: 1px solid var(--neutral-100); border-radius: var(--radius-md); background: var(--neutral-25); min-height: 200px; }
.add-issue-empty { padding: var(--space-6); }

.add-issue-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--neutral-50);
  cursor: pointer;
  transition: background .1s;
  background: var(--neutral-0);

  &:last-child { border-bottom: none; }
  &:hover { background: var(--primary-50); }

  .ir-title { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
}

.add-issue-release-tag { font-size: var(--text-xxs); font-family: var(--font-mono); color: var(--neutral-500); background: var(--neutral-100); padding: 2px 6px; border-radius: var(--radius-full); }

.btn-add-row {
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: var(--primary-500);
  color: #fff;
  border-radius: 50%;
  cursor: pointer;
  flex-shrink: 0;

  &:hover { background: var(--primary-600); }
}

.add-issue-pager { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); padding: var(--space-2) 0 0; flex-shrink: 0; }
.add-issue-total { font-size: var(--text-xs); color: var(--neutral-500); }
.add-issue-pager-btns { display: flex; align-items: center; gap: var(--space-2); }

.pg-btn {
  padding: 4px 10px;
  font-size: var(--text-xs);
  border: 1px solid var(--neutral-200);
  background: var(--neutral-0);
  color: var(--neutral-700);
  border-radius: var(--radius-md);
  cursor: pointer;
  font: inherit;

  &:hover:not(:disabled) { border-color: var(--primary-400); color: var(--primary-600); }
  &:disabled { opacity: .4; cursor: not-allowed; }
}

.pg-info { font-family: var(--font-mono); font-size: var(--text-xs); color: var(--neutral-600); min-width: 50px; text-align: center; }

/* ── Mobile issue row (hidden on desktop) ── */
.mobile-issue-row { display: none; }

/* ── Responsive ── */
/* Between roughly a tablet and a small laptop the bar can hold the tabs, the search box and the
   create button, but not the chips as well. Giving the chips their own line keeps the button on the
   tab line — otherwise the button is the item that wraps and takes a whole row by itself. */
@media (max-width: 1100px) {
  /* The bar has no vertical padding of its own — the tab buttons supply it. Once a second line
     appears it needs its own, or that line sits flush against the bottom edge. */
  .tab-bar {
    padding-bottom: var(--space-2);
  }
  .tab-bar .cat-chip-row {
    margin-left: auto;
    margin-right: 0;
  }
  .tab-bar .tab-bar-actions {
    flex: 0 0 100%;
    justify-content: flex-end;
  }
}

@media (max-width: 768px) {
  .tab-bar {
    flex-wrap: wrap;
    gap: var(--space-1);
    padding-bottom: var(--space-3);

    /* The spacer's job was to force a break right after the tabs; the search box can sit there. */
    .tab-spacer { display: none; }
    .field-project { flex: 0 0 120px; }
    .btn-primary { margin-left: auto; }
    /* Three rows are fine here — the filters need the width more than the bar needs to be short. */
    .tab-bar-actions { flex: 0 0 100%; justify-content: flex-end; gap: var(--space-2); }
    .cat-chip-row { margin-left: auto; }
    .search-wrap { flex: 1 1 auto; min-width: 0; margin-right: 0; }
    .tab-bar-create-btn { margin-left: 0; }
    .search-wrap .field-search { width: 100%; min-width: 0; }
  }

  /* project tab scrolls horizontally instead of wrapping (same as issue list) */
  .project-tab-bar { flex-wrap: nowrap; overflow-x: auto; padding-bottom: 0; }

  .modal-overlay { padding: var(--space-3); }
  .modal-content { max-width: 100%; }

  /* hide desktop grid, show mobile card */
  .desktop-issue { display: none !important; }

  .mobile-issue-row {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: var(--space-2) var(--space-4);
    border-bottom: 1px solid var(--neutral-50);
    cursor: pointer;

    &:last-child { border-bottom: none; }
    &:hover { background: var(--neutral-25); }
  }

  .mobile-issue-top {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;

    .ir-code { flex-shrink: 0; }

    .ir-title {
      flex: 1;
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      font-size: var(--text-sm);
      color: var(--neutral-900);
    }
  }

  .mobile-issue-bottom {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-wrap: wrap;

    .ir-date { margin-left: auto; }
  }

  .mobile-issue-assignee {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: var(--text-xs);
    color: var(--neutral-600);
  }

  .mobile-issue-status { flex-shrink: 0; }
}
</style>
