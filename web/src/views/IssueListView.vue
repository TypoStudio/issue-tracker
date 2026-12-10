<template>
  <div class="page-layout">
    <div class="main-area">
      <!-- Project Tabs -->
      <!-- headerSlotReady: only teleport once the target (.header-project-slot) exists in the DOM.
           When the shell remounts — public view → login → back — teleporting into a missing target
           leaves the ProjectPicker instance null and triggers an 'emitsOptions' patch error. -->
      <Teleport v-if="headerSlotReady" to=".header-project-slot">
        <ProjectPicker
          v-model="activeProject"
          :projects="issueStore.userProjects"
          all-option
          :all-label="t('views.issueListView.tabAll')"
          :counts="projectTabCounts"
        />
      </Teleport>

      <!-- Toolbar -->
      <div ref="toolbarRef" class="toolbar">
        <div class="toolbar-row-1">
          <div class="panel-title">
            {{ t("views.issueListView.panelTitle") }}
            <span class="count">{{ displayTotal }}</span>
            <LoadingInline v-if="issuesLoading" label="" />
          </div>
          <span class="cat-chip-row">
            <button
              v-if="canReadGit"
              type="button"
              class="cat-chip cat-dev"
              :class="{ active: showDevStage }"
              :aria-pressed="showDevStage"
              :title="t('views.issueListView.toggleDevStage')"
              @click="showDevStage = !showDevStage"
            >
              <svg
                class="cat-icon"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
                viewBox="0 0 24 24"
                v-html="actionIcon('git-branch')"
              ></svg>
              {{ t("views.issueListView.col.devStage") }}
            </button>
            <button
              type="button"
              class="cat-chip cat-due"
              :class="{ active: filterDue }"
              @click="filterDue = !filterDue"
            >
              <svg
                class="cat-icon"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
                viewBox="0 0 24 24"
                v-html="actionIcon('calendar')"
              ></svg>
              {{ t("common.due") }}
            </button>
            <button
              v-for="cat in allStatusCategories"
              :key="cat"
              type="button"
              class="cat-chip"
              :class="[
                'cat-' + categoryClass(cat),
                { active: isCatActive(cat) },
              ]"
              @click="toggleCatChip(cat)"
            >
              <svg
                class="cat-icon"
                viewBox="0 0 24 24"
                v-html="categoryIcon(cat)"
              ></svg>
              {{ catLabel(cat) }}
            </button>
          </span>
        </div>
        <div class="filter-group">
          <div class="search-wrap">
            <input
              v-model="keyword"
              type="search"
              :placeholder="t('views.issueListView.searchPlaceholder')"
              class="field field-search"
              @keydown.enter="reloadServerPaged"
            />
            <button
              type="button"
              class="search-btn"
              @click="reloadServerPaged"
              :title="t('views.issueListView.searchTitle')"
            >
              <svg
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                viewBox="0 0 24 24"
                width="14"
                height="14"
                v-html="actionIcon('search')"
              ></svg>
            </button>
          </div>
          <AutocompleteField
            v-model="filterTag"
            :options="tagFilterOptions"
            :placeholder="t('views.issueListView.tagFilterPlaceholder')"
            multiple
            allow-free-input
          />
          <button
            v-if="hasActiveFilters"
            type="button"
            class="btn-reset active"
            @click="resetFilters"
            :title="t('views.issueListView.resetFiltersTitle')"
          >
            <svg
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              viewBox="0 0 24 24"
              width="13"
              height="13"
              v-html="actionIcon('refresh')"
            ></svg>
            {{ t("views.issueListView.resetFilters") }}
          </button>
          <!-- IST-89-1: here rather than in the list footer, which an empty project does not render. -->
          <button
            v-if="!readOnly && activeProject && !isCrmProject"
            class="btn btn-sm btn-ghost"
            :title="t('views.issueTransfer.importTitle')"
            data-test="issue-import-open"
            @click="importOpen = true"
          >
            {{ t("views.issueTransfer.importAction") }}
          </button>
          <button
            v-if="!readOnly"
            class="btn btn-primary desktop-create-btn"
            @click="openCreate"
          >
            {{ t("views.issueListView.newIssue") }}
          </button>
        </div>
        <div v-if="filterTag.length" class="active-tag-bar">
          <span
            v-for="tg in filterTag"
            :key="tg"
            class="active-tag-chip"
            @click="filterTag = filterTag.filter((x) => x !== tg)"
          >
            <svg
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              viewBox="0 0 24 24"
              width="11"
              height="11"
              v-html="actionIcon('close')"
            ></svg>
            {{ t("views.issueListView.tagFilterPrefix", { value: tg }) }}
          </span>
        </div>
      </div>

      <!-- List Panel -->
      <div class="panel" ref="panelRef">
        <!-- Scroll Body (including header) -->
        <div class="panel-scroll">
          <!-- Table Header (sticky) -->
          <div
            class="list-head grid-cols"
            :class="{ 'has-project': !activeProject, 'is-crm': isCrmProject, 'has-resolution': showResolutionCol, 'has-dev': devColOn }"
          >
            <div class="sortable" @click="toggleSort('code')">
              {{ t("views.issueListView.col.code") }}
              <span class="sort-arrow" v-if="sortKey === 'code'"><svg class="sort-arrow-svg" :class="{ 'is-desc': sortDir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span>
            </div>
            <div v-if="!activeProject">
              {{ t("views.issueListView.col.project") }}
            </div>
            <div class="c-title">
              {{ t("views.issueListView.col.title") }}
              <span class="sort-arrow" v-if="sortKey === 'title'"><svg class="sort-arrow-svg" :class="{ 'is-desc': sortDir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span>
              <button
                type="button"
                class="il-toggle-sub"
                :class="{ active: showSubInline }"
                :title="t('views.issueListView.toggleSubInline')"
                :aria-pressed="showSubInline"
                @click.stop="showSubInline = !showSubInline"
              >
                <svg viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('sub-issues')"></svg>
              </button>
            </div>
            <div class="col-release">
              <span class="sortable" @click="toggleSort('type')"
                >{{ isCrmProject ? t('views.crm.form.channel') : t("views.issueListView.col.type") }}
                <span class="sort-arrow" v-if="!isCrmProject && sortKey === 'type'"><svg class="sort-arrow-svg" :class="{ 'is-desc': sortDir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span
              >
              <HeaderFilter
                v-if="!isCrmProject"
                v-model="filterType"
                v-model:open="typeFilterOpen"
                :options="typeFilterOptions"
                :title="t('views.issueListView.colFilter.type')"
                :search-placeholder="t('views.headerFilter.searchPlaceholder')"
                multiple
                compact
                @update:open="
                  (v) => {
                    if (v) {
                      priorityFilterOpen = false;
                      statusCatFilterOpen = false;
                      assigneeFilterOpen = false;
                      reporterFilterOpen = false;
                      releaseFilterOpen = false;
                    }
                  }
                "
              >
                <template #item="{ opt }">
                  <span
                    class="pill"
                    :style="
                      typeHexMap[opt.value]
                        ? {
                            background: typeHexMap[opt.value] + '18',
                            color: typeHexMap[opt.value],
                          }
                        : {}
                    "
                  >
                    <svg
                      class="pill-cat-icon"
                      viewBox="0 0 24 24"
                      v-html="typeIcon(opt.value)"
                    ></svg>
                    {{ opt.label }}
                  </span>
                </template>
              </HeaderFilter>
              <HeaderFilter
                v-else
                v-model="filterChannel"
                v-model:open="typeFilterOpen"
                :options="channelFilterOptions"
                :title="t('views.crm.form.channel')"
                :search-placeholder="t('views.headerFilter.searchPlaceholder')"
                multiple
                compact
                @update:open="(v) => { if (v) { priorityFilterOpen = false; statusCatFilterOpen = false; assigneeFilterOpen = false; reporterFilterOpen = false; releaseFilterOpen = false; } }"
              >
                <template #item="{ opt }">
                  <span class="il-crm-filter-opt"><span v-if="opt.color" class="il-crm-dot" :style="{ background: opt.color }"></span>{{ opt.label }}</span>
                </template>
              </HeaderFilter>
            </div>
            <div class="col-release">
              <span class="sortable" @click="toggleSort('priority')"
                >{{ isCrmProject ? t('views.crm.form.receptionType') : t("views.issueListView.col.priority") }}
                <span class="sort-arrow" v-if="!isCrmProject && sortKey === 'priority'"><svg class="sort-arrow-svg" :class="{ 'is-desc': sortDir === 'asc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span
              >
              <HeaderFilter
                v-if="!isCrmProject"
                v-model="filterPriority"
                v-model:open="priorityFilterOpen"
                :options="priorityFilterOptions"
                :title="t('views.issueListView.colFilter.priority')"
                :search-placeholder="t('views.headerFilter.searchPlaceholder')"
                multiple
                compact
                @update:open="
                  (v) => {
                    if (v) {
                      typeFilterOpen = false;
                      statusCatFilterOpen = false;
                      assigneeFilterOpen = false;
                      reporterFilterOpen = false;
                      releaseFilterOpen = false;
                    }
                  }
                "
              >
                <template #item="{ opt }">
                  <span class="pill prio-pill" :class="opt.tone"
                    ><span
                      class="prio-icon"
                      v-html="priorityIcon(opt.value)"
                    ></span
                    >{{ opt.label }}</span
                  >
                </template>
              </HeaderFilter>
              <HeaderFilter
                v-else
                v-model="filterReception"
                v-model:open="priorityFilterOpen"
                :options="receptionFilterOptions"
                :title="t('views.crm.form.receptionType')"
                :search-placeholder="t('views.headerFilter.searchPlaceholder')"
                multiple
                compact
                @update:open="(v) => { if (v) { typeFilterOpen = false; statusCatFilterOpen = false; assigneeFilterOpen = false; reporterFilterOpen = false; releaseFilterOpen = false; } }"
              >
                <template #item="{ opt }">
                  <span class="il-crm-filter-opt"><span v-if="opt.color" class="il-crm-dot" :style="{ background: opt.color }"></span>{{ opt.label }}</span>
                </template>
              </HeaderFilter>
            </div>
            <div class="col-release">
              <span class="sortable" @click="toggleSort('status')"
                >{{ t("views.issueListView.col.status") }}
                <span class="sort-arrow" v-if="sortKey === 'status'"><svg class="sort-arrow-svg" :class="{ 'is-desc': sortDir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span
              >
              <HeaderFilter
                v-model="filterStatus"
                v-model:open="statusCatFilterOpen"
                :options="statusFilterOptions"
                :title="t('views.issueListView.colFilter.status')"
                :search-placeholder="t('views.headerFilter.searchPlaceholder')"
                multiple
                compact
                @update:open="
                  (v) => {
                    if (v) {
                      typeFilterOpen = false;
                      priorityFilterOpen = false;
                      assigneeFilterOpen = false;
                      reporterFilterOpen = false;
                      releaseFilterOpen = false;
                    }
                  }
                "
              >
                <template #item="{ opt }">
                  <span
                    class="pill"
                    :style="(opt.color || statusHexMap[opt.value as IssueStatus]) ? { background: (opt.color || statusHexMap[opt.value as IssueStatus]) + '18', color: (opt.color || statusHexMap[opt.value as IssueStatus]) } : {}"
                  >
                    <svg
                      class="pill-cat-icon"
                      viewBox="0 0 24 24"
                      v-html="statusCatIcon(opt.value as string)"
                    ></svg>
                    {{ opt.label }}
                  </span>
                </template>
              </HeaderFilter>
            </div>
            <div v-if="showResolutionCol" class="col-release">
              <span class="sortable" @click="toggleSort('resolution')"
                >{{ t("issue.resolution") }}
                <span class="sort-arrow" v-if="sortKey === 'resolution'"><svg class="sort-arrow-svg" :class="{ 'is-desc': sortDir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span
              >
              <HeaderFilter
                v-model="filterIssueResolution"
                v-model:open="resolutionFilterOpen"
                :options="resolutionFilterOptions"
                :title="t('issue.resolution')"
                :search-placeholder="t('views.headerFilter.searchPlaceholder')"
                multiple
                compact
                @update:open="
                  (v) => {
                    if (v) {
                      typeFilterOpen = false;
                      priorityFilterOpen = false;
                      statusCatFilterOpen = false;
                      assigneeFilterOpen = false;
                      reporterFilterOpen = false;
                      releaseFilterOpen = false;
                    }
                  }
                "
              >
                <template #item="{ opt }">
                  <span class="pill" :style="opt.color ? { background: opt.color + '18', color: opt.color } : {}">{{ opt.label }}</span>
                </template>
              </HeaderFilter>
            </div>
            <div v-if="devColOn">{{ t("views.issueListView.col.devStage") }}</div>
            <div class="col-release c-assignee">
              <span class="sortable" @click="toggleSort('assigneeId')"
                >{{ t("views.issueListView.col.assignee") }}
                <span class="sort-arrow" v-if="sortKey === 'assigneeId'"><svg class="sort-arrow-svg" :class="{ 'is-desc': sortDir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span
              >
              <AssigneeFilter
                v-model="filterAssignee"
                v-model:open="assigneeFilterOpen"
                :options="relevantAssigneeOptions"
                :title="t('views.issueListView.colFilter.assignee')"
                @update:open="
                  (v) => {
                    if (v) {
                      typeFilterOpen = false;
                      priorityFilterOpen = false;
                      statusCatFilterOpen = false;
                      reporterFilterOpen = false;
                      releaseFilterOpen = false;
                    }
                  }
                "
              />
            </div>
            <div class="col-release c-reporter">
              <span class="sortable" @click="toggleSort('reporterId')"
                >{{ isCrmProject ? t('views.crm.form.account') : t("views.issueListView.col.reporter") }}
                <span class="sort-arrow" v-if="!isCrmProject && sortKey === 'reporterId'"><svg class="sort-arrow-svg" :class="{ 'is-desc': sortDir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span
              >
              <AssigneeFilter
                v-if="!isCrmProject"
                v-model="filterReporter"
                v-model:open="reporterFilterOpen"
                :options="relevantReporterOptions"
                :title="t('views.issueListView.colFilter.reporter')"
                @update:open="
                  (v) => {
                    if (v) {
                      typeFilterOpen = false;
                      priorityFilterOpen = false;
                      statusCatFilterOpen = false;
                      assigneeFilterOpen = false;
                      releaseFilterOpen = false;
                    }
                  }
                "
              />
              <HeaderFilter
                v-else
                v-model="filterAccount"
                v-model:open="reporterFilterOpen"
                :options="accountFilterOptions"
                :title="t('views.crm.form.account')"
                :search-placeholder="t('views.headerFilter.searchPlaceholder')"
                multiple
                compact
                align-end
                @update:open="(v) => { if (v) { typeFilterOpen = false; priorityFilterOpen = false; statusCatFilterOpen = false; assigneeFilterOpen = false; releaseFilterOpen = false; } }"
              >
                <template #item="{ opt }">
                  <span class="il-crm-filter-opt">{{ opt.label }}</span>
                </template>
              </HeaderFilter>
            </div>
            <div class="c-date" :class="{ 'c-date-filterable': !isCrmProject }">
              <span :class="{ sortable: !isCrmProject }" @click="!isCrmProject && toggleSort('startDate')"
                >{{ isCrmProject ? t("views.issueListView.col.receivedDate") : t("views.issueListView.col.startDate") }}
                <span class="sort-arrow" v-if="!isCrmProject && sortKey === 'startDate'"><svg class="sort-arrow-svg" :class="{ 'is-desc': sortDir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span
              >
              <DateHeaderFilter
                v-if="!isCrmProject"
                v-model:after="filterStartAfter"
                v-model:before="filterStartBefore"
                v-model:open="startFilterOpen"
                :title="t('views.issueListView.colFilter.start')"
              />
            </div>
            <div class="c-date" :class="{ 'c-date-filterable': !isCrmProject }">
              <span :class="{ sortable: !isCrmProject }" @click="!isCrmProject && toggleSort('endDate')"
                >{{ isCrmProject ? t("views.issueListView.col.resolvedDate") : t("views.issueListView.col.endDate") }}
                <span class="sort-arrow" v-if="!isCrmProject && sortKey === 'endDate'"><svg class="sort-arrow-svg" :class="{ 'is-desc': sortDir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span
              >
              <DateHeaderFilter
                v-if="!isCrmProject"
                v-model:after="filterEndAfter"
                v-model:before="filterEndBefore"
                v-model:open="endFilterOpen"
                :title="t('views.issueListView.colFilter.end')"
              />
            </div>
            <div class="c-date c-date-filterable">
              <span class="sortable" @click="toggleSort('createdAt')"
                >{{ t("views.issueListView.col.createdAt") }}
                <span class="sort-arrow" v-if="sortKey === 'createdAt'"><svg class="sort-arrow-svg" :class="{ 'is-desc': sortDir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span
              >
              <DateHeaderFilter
                v-model:after="filterCreatedAfter"
                v-model:before="filterCreatedBefore"
                v-model:open="createdFilterOpen"
                :title="t('views.issueListView.colFilter.created')"
              />
            </div>
            <div class="c-date c-date-filterable">
              <span class="sortable" @click="toggleSort('updatedAt')"
                >{{ t("views.issueListView.col.updatedAt") }}
                <span class="sort-arrow" v-if="sortKey === 'updatedAt'"><svg class="sort-arrow-svg" :class="{ 'is-desc': sortDir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span
              >
              <DateHeaderFilter
                v-model:after="filterUpdatedAfter"
                v-model:before="filterUpdatedBefore"
                v-model:open="updatedFilterOpen"
                :title="t('views.issueListView.colFilter.updated')"
              />
            </div>
            <div v-if="!isCrmProject" class="col-release">
              <span class="sortable" @click="toggleSort('releaseId')"
                >{{ t("views.issueListView.col.release") }}
                <span class="sort-arrow" v-if="sortKey === 'releaseId'"><svg class="sort-arrow-svg" :class="{ 'is-desc': sortDir === 'desc' }" viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6,14 12,8 18,14"/></svg></span></span
              >
              <HeaderFilter
                v-model="filterRelease"
                v-model:open="releaseFilterOpen"
                :options="releaseFilterOptions"
                :title="t('views.issueListView.colFilter.release')"
                :search-placeholder="t('views.headerFilter.searchPlaceholder')"
                :multiple="false"
                align-end
                compact
                @update:open="
                  (v) => {
                    if (v) {
                      typeFilterOpen = false;
                      priorityFilterOpen = false;
                      statusCatFilterOpen = false;
                      assigneeFilterOpen = false;
                      reporterFilterOpen = false;
                    }
                  }
                "
              >
                <template #item="{ opt }">
                  <span class="pill" :class="opt.tone || 'primary'">{{
                    opt.label
                  }}</span>
                </template>
              </HeaderFilter>
            </div>
            <div></div>
          </div>
          <div v-if="!issuesLoading && displayTotal === 0" class="empty">
            <strong>{{ t("views.issueListView.empty.title") }}</strong>
            <p>{{ t("views.issueListView.empty.subtitle") }}</p>
          </div>

          <!-- skeleton: placeholder cells at the same height as real rows during first server-page load -->
          <template v-if="!serverPaged && issuesLoading">
            <div
              v-for="i in 8"
              :key="`sk-${i}`"
              class="row grid-cols desktop-row sk-row"
              :class="{ 'has-project': !activeProject, 'is-crm': isCrmProject, 'has-resolution': showResolutionCol, 'has-dev': devColOn }"
            >
              <!-- code -->
              <div class="sk-cell"><Skeleton width="40" height="14" /></div>
              <!-- project (all tab) -->
              <div v-if="!activeProject" class="sk-cell">
                <Skeleton width="50" height="20" radius="var(--radius-full)" />
              </div>
              <!-- title -->
              <div class="sk-cell sk-title">
                <Skeleton width="80%" height="14" />
              </div>
              <!-- type -->
              <div class="sk-cell">
                <Skeleton width="40" height="14" radius="var(--radius-full)" />
              </div>
              <!-- priority -->
              <div class="sk-cell">
                <Skeleton width="50" height="14" radius="var(--radius-full)" />
              </div>
              <!-- status -->
              <div class="sk-cell">
                <Skeleton width="60" height="20" radius="var(--radius-full)" />
              </div>
              <!-- resolution -->
              <div v-if="showResolutionCol" class="sk-cell">
                <Skeleton width="52" height="20" radius="var(--radius-full)" />
              </div>
              <!-- local dev stage -->
              <div v-if="devColOn" class="sk-cell">
                <Skeleton width="52" height="20" radius="var(--radius-full)" />
              </div>
              <!-- assignee -->
              <div class="sk-cell">
                <Skeleton width="22" height="22" shape="circle" />
              </div>
              <!-- reporter -->
              <div class="sk-cell">
                <Skeleton width="22" height="22" shape="circle" />
              </div>
              <!-- start date -->
              <div class="sk-cell"><Skeleton width="50" height="12" /></div>
              <!-- due date -->
              <div class="sk-cell"><Skeleton width="50" height="12" /></div>
              <!-- progress -->
              <div class="sk-cell"><Skeleton width="30" height="12" /></div>
              <!-- release -->
              <div v-if="!isCrmProject" class="sk-cell"><Skeleton width="60" height="14" /></div>
              <!-- empty col -->
              <div class="sk-cell"></div>
            </div>
          </template>

          <!-- skeleton (mobile) -->
          <template v-if="!serverPaged && issuesLoading">
            <div
              v-for="i in 8"
              :key="`sk-mob-${i}`"
              class="mobile-row sk-mobile-row"
            >
              <div class="mobile-row-top">
                <Skeleton width="70%" height="14" />
              </div>
              <div class="mobile-row-bottom">
                <Skeleton width="50px" height="12" />
                <Skeleton
                  width="60px"
                  height="20"
                  radius="var(--radius-full)"
                />
                <Skeleton
                  width="70px"
                  height="20"
                  radius="var(--radius-full)"
                />
                <Skeleton
                  width="22px"
                  height="22px"
                  shape="circle"
                  style="margin-left: auto"
                />
              </div>
            </div>
          </template>

          <div
            v-for="issue in displayList"
            :key="issue.id"
            class="issue-row-wrap"
            :class="{ 'is-sub-row': subRowIds.has(issue.id) }"
            @click="selectIssue(issue)"
          >
            <!-- desktop: standard grid row -->
            <div
              class="row grid-cols desktop-row"
              :class="{ 'has-project': !activeProject, 'is-crm': isCrmProject, 'has-resolution': showResolutionCol, 'has-dev': devColOn }"
            >
              <div>
                <span
                  class="code-text code-link"
                  @click.stop="openIssue(issue)"
                  >{{ issue.code }}</span
                >
              </div>
              <div v-if="!activeProject">
                <span
                  class="project-badge"
                  :style="{
                    background:
                      issueStore.getProjectById(issue.projectId)?.color + '18',
                    color: issueStore.getProjectById(issue.projectId)?.color,
                  }"
                >
                  {{ issueStore.getProjectName(issue.projectId) }}
                </span>
              </div>
              <div class="c-title">
                <svg v-if="issue.parentId" class="sub-row-icon" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('sub-issues')"></svg><span v-if="issue.tags && issue.tags.length" class="title-tag-chip">{{ issue.tags[0] }}</span><span class="title-text">{{ issue.title }}</span
                ><button
                  v-if="getSubIssueCount(issue.id)"
                  type="button"
                  class="sub-inline-badge"
                  :class="{ expanded: isExpanded(issue.id) }"
                  :aria-pressed="isExpanded(issue.id)"
                  :title="t('views.issueListView.toggleSubInline')"
                  @click.stop="toggleExpand(issue)"
                  ><svg viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('sub-issues')"></svg>
                  {{ badgeCount(getSubIssueCount(issue.id)) }}</button
                ><span
                  v-if="getCommentCount(issue)"
                  class="comment-badge"
                  :title="t('issue.comments')"
                  ><svg
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    viewBox="0 0 24 24"
                    width="11"
                    height="11"
                    v-html="actionIcon('message')"
                  ></svg>
                  {{ badgeCount(getCommentCount(issue)) }}</span
                ><span
                  v-if="getAttachmentSummary(issue).image"
                  class="comment-badge attach-badge"
                  :title="t('views.fileAttachments.label')"
                  ><svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" v-html="actionIcon('editor-image')"></svg>
                  {{ badgeCount(getAttachmentSummary(issue).image) }}</span
                ><span
                  v-if="getAttachmentSummary(issue).document"
                  class="comment-badge attach-badge"
                  :title="t('views.fileAttachments.label')"
                  ><svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" v-html="actionIcon('file-text')"></svg>
                  {{ badgeCount(getAttachmentSummary(issue).document) }}</span
                ><span
                  v-if="getAttachmentSummary(issue).other"
                  class="comment-badge attach-badge"
                  :title="t('views.fileAttachments.label')"
                  ><svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" v-html="actionIcon('attach')"></svg>
                  {{ badgeCount(getAttachmentSummary(issue).other) }}</span
                >
              </div>
              <div>
                <span v-if="isCrmProject" class="il-crm-cell"><span v-if="crmTaxColor('channel', issue.crm?.channel)" class="il-crm-dot" :style="{ background: crmTaxColor('channel', issue.crm?.channel) }"></span>{{ crmTaxLabel('channel', issue.crm?.channel) }}</span>
                <span
                  v-else
                  class="pill pill-sm"
                  :style="
                    typeHexMap[issue.type]
                      ? {
                          background: typeHexMap[issue.type] + '18',
                          color: typeHexMap[issue.type],
                        }
                      : {}
                  "
                  ><svg
                    class="pill-cat-icon"
                    viewBox="0 0 24 24"
                    v-html="typeIcon(issue.type)"
                  ></svg>
                  {{ typeLabelMap[issue.type] }}</span
                >
              </div>
              <div>
                <span v-if="isCrmProject" class="il-crm-cell"><span v-if="crmTaxColor('reception_type', issue.crm?.receptionType)" class="il-crm-dot" :style="{ background: crmTaxColor('reception_type', issue.crm?.receptionType) }"></span>{{ crmTaxLabel('reception_type', issue.crm?.receptionType) }}</span>
                <span
                  v-else
                  class="pill pill-sm prio-pill"
                  :class="priorityToneMap[issue.priority]"
                >
                  <span
                    class="prio-icon"
                    v-html="priorityIcon(issue.priority)"
                  ></span>
                  {{ priorityLabelMap[issue.priority] }}
                </span>
              </div>
              <div @click.stop>
                <IssueStatusPill
                  :status="issue.status"
                  :chevron="canEditRow(issue)"
                  @click="canEditRow(issue) && toggleMenu(issue.id, $event)"
                />
              </div>
              <div v-if="showResolutionCol">
                <span
                  v-if="issue.resolution"
                  class="pill pill-sm"
                  :style="resolutionHexMap[issue.resolution] ? { background: resolutionHexMap[issue.resolution] + '18', color: resolutionHexMap[issue.resolution] } : {}"
                  >{{ resolutionLabelMap[issue.resolution] }}</span
                >
                <span v-else class="il-res-empty">—</span>
              </div>
              <div v-if="devColOn">
                <!-- IST-115-4: the chip opens the issue's live conversation, or the work window to start one. -->
                <span
                  v-if="devStageKey(issue.code, issue.status)"
                  class="dev-chip"
                  :class="['dev-' + devStageKey(issue.code, issue.status), { 'dev-chip-open': canOpenWork }]"
                  :title="canOpenWork ? t('views.issueListView.devStageOpen') + '\n' + devTooltip(issue.code) : devTooltip(issue.code)"
                  :role="canOpenWork ? 'button' : undefined"
                  :tabindex="canOpenWork ? 0 : undefined"
                  @click="onDevChip($event, issue)"
                  @keydown.enter="onDevChip($event, issue)"
                >{{ t('agent.devStatus.stage.' + devStageKey(issue.code, issue.status)) }}</span>
                <!-- Blank means "no local branches", so an unfinished scan has to say it is still running. -->
                <LoadingInline v-else-if="devScanning" :label="t('views.release.devScanning')" />
              </div>
              <div class="c-assignee">
                <span class="avatar-stack">
                  <UserAvatar
                    v-for="(aid, i) in assigneeIdsOf(issue).slice(0, 3)"
                    :key="aid"
                    :id="aid"
                    :size="22"
                    class="avatar-stack-item member-clickable"
                    :style="{
                      zIndex: 3 - i,
                      marginLeft: i === 0 ? '0' : '-8px',
                    }"
                    :title="issueStore.getAssigneeName(aid)"
                    @click.stop="goToProfile(aid)"
                  />
                  <span
                    v-if="assigneeIdsOf(issue).length > 3"
                    class="avatar avatar-more"
                    :style="{ marginLeft: '-8px' }"
                    >+{{ assigneeIdsOf(issue).length - 3 }}</span
                  >
                </span>
                <span
                  class="assignee-name member-clickable"
                  :class="{
                    'text-xs': assigneeIdsOf(issue).length == 0,
                    'name-withdrawn': assigneeIdsOf(issue).length === 1 && issueStore.isAssigneeInactive(issue.assigneeId),
                  }"
                  @click.stop="!canEditRow(issue) ? goToProfile(issue.assigneeId) : toggleAssigneeMenu(issue.id, $event)"
                  >{{
                    assigneeIdsOf(issue).length === 0
                      ? t("views.assigneeSelect.unassigned")
                      : assigneeIdsOf(issue).length === 1
                      ? issueStore.getAssigneeName(issue.assigneeId)
                      : t("views.issueListView.assigneeAndOthers", {
                          name: issueStore.getAssigneeName(issue.assigneeId),
                          n: assigneeIdsOf(issue).length - 1,
                        })
                  }}</span
                >
                <button
                  v-if="canEditRow(issue)"
                  type="button"
                  class="assignee-edit-btn"
                  :title="t('views.issueListView.colFilter.assignee')"
                  @click.stop="toggleAssigneeMenu(issue.id, $event)"
                >
                  <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-down')"></svg>
                </button>
              </div>
              <div class="c-reporter">
                <span v-if="isCrmProject" class="il-crm-cell">{{ crmAccountName(issue.accountId) }}</span>
                <template v-else>
                <UserAvatar
                  v-if="issue.reporterId"
                  :id="issue.reporterId"
                  :size="18"
                  class="reporter-ava member-clickable"
                  @click.stop="goToProfile(issue.reporterId)"
                />
                <span
                  class="reporter-name member-clickable"
                  :class="{ 'name-withdrawn': issue.reporterId && issueStore.isAssigneeInactive(issue.reporterId) }"
                  @click.stop="goToProfile(issue.reporterId)"
                  >{{ issue.reporterId ? issueStore.getAssigneeName(issue.reporterId) : "—" }}</span
                >
                </template>
              </div>
              <div class="c-date">
                <span class="date-mono">{{
                  isCrmProject ? formatShortDate(issue.crm?.receivedAt || issue.createdAt) : formatShortDate(issue.startDate)
                }}</span>
              </div>
              <div class="c-date">
                <span class="date-mono" :class="isCrmProject ? '' : dueClass(issue)">{{
                  isCrmProject ? formatShortDate(issue.resolvedAt || '') : formatShortDate(issue.endDate)
                }}</span>
              </div>
              <div class="c-date">
                <span class="date-mono">{{
                  formatShortDate(issue.createdAt)
                }}</span>
              </div>
              <div class="c-date">
                <span class="date-mono">{{
                  formatShortDate(issue.updatedAt)
                }}</span>
              </div>
              <div v-if="!isCrmProject" @click.stop>
                <select
                  class="release-select"
                  :value="issue.releaseId"
                  :disabled="!canEditRow(issue)"
                  @change="setRelease(issue.id, ($event.target as HTMLSelectElement).value)"
                >
                  <option value="">—</option>
                  <option
                    v-for="r in getPlannedReleases(issue.projectId)"
                    :key="r.id"
                    :value="r.id"
                  >
                    {{ r.code }}
                  </option>
                </select>
              </div>
              <div>
                <button
                  v-if="canDeleteRow(issue)"
                  class="btn-del icon-btn"
                  @click.stop="removeIssue(issue)"
                  :title="t('common.delete')"
                >
                  <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="15" height="15" v-html="actionIcon('trash')"></svg>
                </button>
              </div>
            </div>
            <!-- mobile: 2-row card row -->
            <div class="mobile-row">
              <div class="mobile-row-top">
                <svg v-if="issue.parentId" class="sub-row-icon" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('sub-issues')"></svg><span v-if="issue.tags && issue.tags.length" class="title-tag-chip">{{ issue.tags[0] }}</span><span class="title-text">{{ issue.title }}</span>
                <span v-if="getCommentCount(issue)" class="comment-badge"
                  ><svg
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    viewBox="0 0 24 24"
                    width="10"
                    height="10"
                    v-html="actionIcon('message')"
                  ></svg>
                  {{ badgeCount(getCommentCount(issue)) }}</span
                ><span
                  v-if="getAttachmentSummary(issue).image"
                  class="comment-badge attach-badge"
                  :title="t('views.fileAttachments.label')"
                  ><svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" v-html="actionIcon('editor-image')"></svg>
                  {{ badgeCount(getAttachmentSummary(issue).image) }}</span
                ><span
                  v-if="getAttachmentSummary(issue).document"
                  class="comment-badge attach-badge"
                  :title="t('views.fileAttachments.label')"
                  ><svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" v-html="actionIcon('file-text')"></svg>
                  {{ badgeCount(getAttachmentSummary(issue).document) }}</span
                ><span
                  v-if="getAttachmentSummary(issue).other"
                  class="comment-badge attach-badge"
                  :title="t('views.fileAttachments.label')"
                  ><svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" v-html="actionIcon('attach')"></svg>
                  {{ badgeCount(getAttachmentSummary(issue).other) }}</span
                >
              </div>
              <div class="mobile-row-bottom">
                <span
                  class="code-text code-link"
                  @click.stop="openIssue(issue)"
                  >{{ issue.code }}</span
                >
                <span
                  class="pill pill-sm prio-pill"
                  :class="priorityToneMap[issue.priority]"
                  ><span
                    class="prio-icon"
                    v-html="priorityIcon(issue.priority)"
                  ></span
                  >{{ priorityLabelMap[issue.priority] }}</span
                >
                <span class="mobile-status" @click.stop>
                  <IssueStatusPill
                    small
                    :status="issue.status"
                    :chevron="canEditRow(issue)"
                    @click="canEditRow(issue) && toggleMenu(issue.id, $event)"
                  />
                </span>
                <span
                  class="mobile-assignee member-clickable"
                  :class="{ 'name-withdrawn': issue.assigneeId && issueStore.isAssigneeInactive(issue.assigneeId) }"
                  @click.stop="goToProfile(issue.assigneeId)"
                >
                  <UserAvatar :id="issue.assigneeId" :size="18" />
                  {{ issueStore.getAssigneeName(issue.assigneeId) }}
                </span>
                <button
                  v-if="getSubIssueCount(issue.id)"
                  type="button"
                  class="mobile-sub-badge"
                  :class="{ expanded: isExpanded(issue.id) }"
                  :aria-pressed="isExpanded(issue.id)"
                  :title="t('views.issueListView.subItemsLabel', { n: getSubIssueCount(issue.id) })"
                  @click.stop="toggleExpand(issue)"
                  ><svg viewBox="0 0 24 24" width="10" height="10" v-html="actionIcon('sub-issues')"></svg>
                  {{ badgeCount(getSubIssueCount(issue.id)) }}</button
                >
                <span class="date-mono" :class="dueClass(issue)">{{
                  formatShortDate(issue.endDate)
                }}</span>
              </div>
            </div>
          </div>
        </div>

        <!-- Pagination: left (count/page size) · center (page navigation) · right (Excel download) -->
        <div v-if="displayTotal > 0" class="panel-foot">
          <div class="foot-left">
            <span class="foot-info"
              >{{ (page - 1) * perPage + 1 }}–{{
                Math.min(page * perPage, displayTotal)
              }}
              / {{ displayTotal }}</span
            >
            <select v-model.number="perPage" class="field field-xs per-page-select">
              <option v-for="n in [10, 20, 30, 50]" :key="n" :value="n">
                {{ n }}
              </option>
            </select>
          </div>
          <div class="pager">
            <button class="pg" :disabled="page <= 1" @click="page = 1">
              &laquo;
            </button>
            <button class="pg" :disabled="page <= 1" @click="page--">
              &lsaquo;
            </button>
            <template v-for="p in pageNumbers" :key="p">
              <button
                v-if="typeof p === 'number'"
                class="pg"
                :class="{ active: p === page }"
                @click="page = p"
              >
                {{ p }}
              </button>
              <span v-else class="pg-dots">…</span>
            </template>
            <button class="pg" :disabled="page >= totalPages" @click="page++">
              &rsaquo;
            </button>
            <button
              class="pg"
              :disabled="page >= totalPages"
              @click="page = totalPages"
            >
              &raquo;
            </button>
          </div>
          <div class="foot-actions">
            <div class="il-summary-dd" @click.stop>
              <button
                type="button"
                class="il-export-btn il-summary-btn"
                :title="t('views.issueListView.copySummary.title')"
                @click="summaryMenuOpen = !summaryMenuOpen"
              >
                <svg v-if="!summaryCopied" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('clipboard')"></svg>
                <svg v-else fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('check')"></svg>
                <span class="foot-btn-label">{{ summaryCopied ? t("views.issueListView.copySummary.copied") : t("views.issueListView.copySummary.label") }}</span>
              </button>
              <div v-if="summaryMenuOpen" class="il-summary-list">
                <button
                  v-for="lv in SUMMARY_LEVELS"
                  :key="lv"
                  type="button"
                  class="il-summary-item"
                  @click="copySummary(lv)"
                >
                  {{ t(`views.issueListView.copySummary.level${lv}`) }}
                </button>
              </div>
            </div>
            <button
              v-if="!readOnly"
              type="button"
              class="il-export-btn"
              :disabled="exporting"
              :title="t('views.issueListView.exportExcel')"
              @click="exportExcel"
            >
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('download')"></svg>
              <span class="foot-btn-label">{{ exporting ? t("views.issueListView.exporting") : t("views.issueListView.exportExcel") }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Panel Resizer -->
    <div
      v-if="selectedIssue"
      class="panel-resizer"
      @mousedown.prevent="startPanelResize"
    ></div>

    <!-- Right Panel -->
    <aside
      v-if="selectedIssue"
      class="detail-panel"
      :style="{ width: panelWidth + 'px' }"
    >
      <div class="dp-header">
        <div class="dp-header-left">
          <input
            v-if="panelMode === 'edit'"
            v-model="selectedIssue.code"
            class="dp-code-input"
          />
          <span
            v-else
            class="dp-code dp-code-copy"
            @click="copyCode"
            :title="
              codeCopied
                ? t('views.issueDetailModal.copiedMark')
                : t('views.issueDetailModal.copyCode')
            "
            >{{ selectedIssue.code
            }}<span v-if="codeCopied" class="copy-tip">{{
              t("views.issueDetailModal.copied")
            }}</span></span
          >
          <span
            v-if="panelMode === 'view'"
            class="pill pill-lg"
            :style="
              typeHexMap[selectedIssue.type]
                ? {
                    background: typeHexMap[selectedIssue.type] + '18',
                    color: typeHexMap[selectedIssue.type],
                  }
                : {}
            "
            ><svg
              class="pill-cat-icon"
              viewBox="0 0 24 24"
              v-html="typeIcon(selectedIssue.type)"
            ></svg>
            {{ typeLabelMap[selectedIssue.type] }}</span
          >
        </div>
        <div class="dp-header-actions">
          <button
            class="refresh-btn"
            :class="{ spinning: panelRefreshing }"
            @click="panelRefresh"
            :title="t('common.refresh')"
          >
            <svg
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              viewBox="0 0 24 24"
              width="14"
              height="14"
              v-html="actionIcon('refresh')"
            ></svg>
          </button>
          <!-- IST-89-1: .itk / PDF export. CRM issues wait for the CRM stage of the transfer. -->
          <button
            v-if="panelMode === 'view' && !readOnly && !isCrmProject"
            class="btn btn-sm btn-ghost dp-icon-btn"
            @click="exportTarget = selectedIssue"
            :title="t('views.issueTransfer.exportAction')"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('download')"></svg>
          </button>
          <button
            class="btn btn-sm btn-ghost dp-link dp-icon-btn"
            @click="copyLink"
            :title="
              linkCopied
                ? t('views.issueDetailModal.copiedMark')
                : t('views.issueDetailModal.copyLink')
            "
          >
            <svg
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              viewBox="0 0 24 24"
              width="14"
              height="14"
              v-html="actionIcon(linkCopied ? 'check' : 'link')"
            ></svg>
          </button>
          <button
            v-if="panelMode === 'view' && canEditRow(selectedIssue)"
            class="btn btn-sm btn-ghost dp-btn-primary dp-icon-btn"
            @click="startEdit"
            :title="t('views.issueDetailModal.editIssue')"
          >
            <svg
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
              viewBox="0 0 24 24"
              width="13"
              height="13"
              v-html="actionIcon('edit')"
            ></svg>
          </button>
          <!-- IST-72: no edit rights — a lock in place of the edit button says why. -->
          <span
            v-else-if="panelMode === 'view' && !readOnly"
            class="dp-view-only dp-icon-btn"
            :title="t('views.issueDetailModal.viewOnlyHint')"
            data-test="panel-view-only"
          >
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('lock')"></svg>
          </span>
          <button v-else-if="panelMode === 'edit'" class="btn btn-sm btn-ghost" @click="cancelEdit">
            {{ t("common.cancel") }}
          </button>
          <button
            v-if="panelMode === 'view' && canDeleteRow(selectedIssue)"
            class="btn btn-sm btn-ghost dp-btn-danger icon-btn dp-icon-btn"
            @click="selectedIssue && removeIssue(selectedIssue)"
            :title="t('common.delete')"
          >
            <svg
              fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('trash')"></svg>
          </button>
        </div>
        <!-- Narrow: top row right = agent · conversation · expand · close. Wide: this box is
             `display: contents` and its children are placed by `order` (see .dp-header). -->
        <div class="dp-header-end">
          <AgentActions
            v-if="panelMode === 'view' && !readOnly"
            icon-only
            class="dp-agent"
            :issue="{ id: selectedIssue.id, code: selectedIssue.code, title: selectedIssue.title, description: selectedIssue.description, type: selectedIssue.type, status: selectedIssue.status, parentId: selectedIssue.parentId }"
            :parent="panelParentIssue ? { code: panelParentIssue.code, title: panelParentIssue.title } : null"
            :comments="panelAgentComments"
          />
          <button
            v-if="panelMode === 'view'"
            class="btn btn-sm btn-ghost"
            @click="openModal"
            :title="t('views.issueListView.expandToModal')"
          >
            <svg
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              viewBox="0 0 24 24"
              width="14"
              height="14"
              v-html="actionIcon('maximize')"
            ></svg>
          </button>
          <button class="dp-close" @click="deselectIssue">&times;</button>
        </div>
      </div>

      <!-- View Mode -->
      <div v-if="panelMode === 'view'" class="dp-body">
        <IssueDetailContent
          ref="panelContentRef"
          :issue="selectedIssue"
          @filter-tag="setFilterTag"
          @open-parent="onPanelOpenParent"
          @open-sub-issue="onPanelOpenSubIssue"
          @navigate-issue-by-code="onPanelNavigateByCode"
        />

        <!-- comments -->
        <div class="dp-comments">
          <div class="dp-comments-header">
            {{ t("views.issueDetailModal.comments") }}
            <span class="dp-comments-count">{{
              (selectedIssue.comments || []).length
            }}</span>
          </div>
          <div
            v-for="c in panelSortedComments"
            :key="c.id"
            class="dp-comment-item"
          >
            <UserAvatar
              :id="c.userId"
              :name="c.userName"
              :size="24"
              :fallback-letter="c.userName?.charAt(0) || '?'"
              class="dp-comment-avatar"
              :title="c.userName"
            />
            <div class="dp-comment-body">
              <div class="dp-comment-meta">
                <strong
                  class="dp-comment-user-link"
                  @click.stop="openUserProfile(c.userName)"
                  >{{ c.userName }}</strong
                >
                <span v-if="c.importedMarker" class="pill pill-sm" :title="t('views.issueTransfer.importedTooltip')">{{ t('views.issueTransfer.imported') }}</span>
                <span
                  >{{ formatRelative(c.createdAt)
                  }}{{
                    c.updatedAt
                      ? " (" + t("views.issueDetailModal.edited") + ")"
                      : ""
                  }}</span
                >
                <span
                  v-if="isPanelMyComment(c.userId)"
                  class="dp-comment-actions"
                >
                  <button
                    class="dp-comment-action-btn"
                    @click="startPanelEditComment(c)"
                  >
                    <svg
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.8"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      viewBox="0 0 24 24"
                      width="11"
                      height="11"
                      v-html="actionIcon('edit')"
                    ></svg>
                    {{ t("common.edit") }}
                  </button>
                  <button
                    class="dp-comment-action-btn danger"
                    :disabled="panelRemoveCommentBusy === c.id"
                    @click="removePanelComment(c.id)"
                  >
                    <BusySlot :state="panelRemoveCommentBusy === c.id" :size="10">{{ t("common.delete") }}</BusySlot>
                  </button>
                </span>
              </div>
              <div
                v-if="panelEditingCommentId === c.id"
                class="dp-comment-edit-area"
              >
                <textarea
                  ref="panelEditCommentTextarea"
                  v-model="panelEditingCommentText"
                  rows="2"
                  class="dp-comment-textarea"
                  @input="autoResizePanelEditTextarea"
                ></textarea>
                <div
                  v-if="panelEditingCommentAttachments.length"
                  class="dp-comment-attachments"
                >
                  <template
                    v-for="att in panelEditingCommentAttachments"
                    :key="att.id"
                  >
                    <span
                      v-if="isImageAttachment(att)"
                      class="cmt-att-thumb-wrap"
                    >
                      <a
                        class="cmt-att-thumb"
                        @click.prevent="openCommentAttachment(c.id, att)"
                        :title="att.fileName"
                      >
                        <img
                          v-if="commentThumbs[att.id]"
                          :src="commentThumbs[att.id]"
                          :alt="att.fileName"
                        />
                      </a>
                      <button
                        type="button"
                        class="cmt-att-thumb-remove cmt-att-thumb-remove-edit"
                        @click.stop="removePanelEditingAttachment(att.id)"
                        :title="t('views.issueDetailModal.deleteAttachment')"
                      >
                        &times;
                      </button>
                    </span>
                    <span v-else class="cmt-att-chip">
                      <a
                        class="cmt-att-chip-link"
                        @click.prevent="openCommentAttachment(c.id, att)"
                      >
                        <svg
                          fill="none"
                          stroke="currentColor"
                          stroke-width="2"
                          viewBox="0 0 24 24"
                          width="11"
                          height="11"
                          v-html="actionIcon('attach')"
                        ></svg>
                        <span>{{ att.fileName }}</span>
                      </a>
                      <button
                        type="button"
                        class="cmt-att-remove"
                        @click.stop="removePanelEditingAttachment(att.id)"
                        :title="t('views.issueDetailModal.deleteAttachment')"
                      >
                        &times;
                      </button>
                    </span>
                  </template>
                </div>
                <div class="dp-comment-edit-btns">
                  <button
                    class="dp-comment-submit"
                    :disabled="
                      (!panelEditingCommentText.trim() &&
                        !panelEditingCommentAttachments.length) ||
                      panelEditCommentSaving
                    "
                    @click="savePanelEditComment(c.id)"
                  >
                    <BusySlot :state="panelEditCommentSaving" :size="11"><svg
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.8"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      viewBox="0 0 24 24"
                      width="12"
                      height="12"
                      v-html="actionIcon('save')"
                    ></svg></BusySlot>
                    {{ t("common.save") }}
                  </button>
                  <button
                    class="dp-comment-cancel"
                    @click="cancelPanelEditComment"
                  >
                    {{ t("common.cancel") }}
                  </button>
                </div>
              </div>
              <div
                v-else
                class="dp-comment-content"
                v-html="renderMention(c.content)"
                @click="onMentionClick"
              ></div>
              <div
                v-if="(c as any).attachments?.length"
                class="dp-comment-attachments"
              >
                <template v-for="att in (c as any).attachments" :key="att.id">
                  <span
                    v-if="isImageAttachment(att)"
                    class="cmt-att-thumb-wrap"
                  >
                    <a
                      class="cmt-att-thumb"
                      @click.prevent="openCommentAttachment(c.id, att)"
                      :title="att.fileName"
                    >
                      <img
                        v-if="commentThumbs[att.id]"
                        :src="commentThumbs[att.id]"
                        :alt="att.fileName"
                      />
                    </a>
                    <button
                      v-if="isPanelMyComment(c.userId)"
                      type="button"
                      class="cmt-att-thumb-remove"
                      @click.stop="removePanelCommentAttachment(c, att.id)"
                      :title="t('views.issueDetailModal.deleteAttachment')"
                    >
                      &times;
                    </button>
                  </span>
                  <span v-else class="cmt-att-chip">
                    <a
                      class="cmt-att-chip-link"
                      @click.prevent="openCommentAttachment(c.id, att)"
                    >
                      <svg
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                        viewBox="0 0 24 24"
                        width="11"
                        height="11"
                        v-html="actionIcon('attach')"
                      ></svg>
                      <span>{{ att.fileName }}</span>
                    </a>
                    <button
                      v-if="isPanelMyComment(c.userId)"
                      type="button"
                      class="cmt-att-remove"
                      @click.stop="removePanelCommentAttachment(c, att.id)"
                      :title="t('views.issueDetailModal.deleteAttachment')"
                    >
                      &times;
                    </button>
                  </span>
                </template>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- comment input (fixed at bottom) -->
      <div v-if="panelMode === 'view'" class="dp-comment-input-fixed">
        <!-- One card, like the agent conversation's composer (IST-7). -->
        <div
          v-file-drop="!readOnly && onPanelCommentDrop"
          class="cmt-composer"
          :class="{ 'is-disabled': readOnly }"
        >
          <div v-if="panelCommentFiles.length" class="dp-comment-pending">
            <span
              v-for="(f, i) in panelCommentFiles"
              :key="i"
              class="cmt-att-chip"
            >
              <span>{{ f.name }}</span>
              <button
                type="button"
                class="cmt-att-remove"
                @click="removePanelCommentFile(i)"
                :title="t('views.issueDetailModal.removeAttachment')"
              >
                &times;
              </button>
            </span>
          </div>
          <div class="cmt-composer-row">
          <UserAvatar
            :id="authStore.currentUser?.userId || ''"
            :name="authStore.currentUser?.name || ''"
            :size="24"
            :fallback-letter="authStore.currentUser?.name?.charAt(0) || '?'"
            class="dp-comment-avatar"
          />
          <div class="dp-mention-wrap">
            <textarea
              ref="panelCommentTextarea"
              v-model="panelCommentText"
              rows="1"
              :placeholder="t('views.issueDetailModal.commentPlaceholder')"
              class="cmt-composer-input"
              @input="onPanelCommentTextareaInput"
              @keydown="onPanelCommentKeydown"
              @paste="onPanelCommentPaste"
            ></textarea>
            <MentionDropdown
              :open="panelMentionOpen"
              :items="panelMentionFiltered"
              :active-index="panelMentionIdx"
              @select="selectPanelMention"
            />
          </div>
          </div>
          <div class="cmt-composer-bar">
            <label
              class="cmt-composer-icon"
              :class="{ 'is-disabled': readOnly }"
              :title="t('views.issueDetailModal.addAttachment')"
            >
              <input
                type="file"
                multiple
                class="dp-comment-attach-input"
                :disabled="readOnly"
                @change="onPanelCommentFiles"
              />
              <svg
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                viewBox="0 0 24 24"
                width="17"
                height="17"
                v-html="actionIcon('plus')"
              ></svg>
            </label>
            <button
              class="cmt-composer-send"
              :disabled="
                (!panelCommentText.trim() && !panelCommentFiles.length) ||
                panelCommentSubmitting || readOnly
              "
              @click="submitPanelComment"
            >
              <BusySlot :state="busy.state('panelComment')" :size="13"><svg
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                viewBox="0 0 24 24"
                width="15"
                height="15"
                v-html="actionIcon('send')"
              ></svg></BusySlot>
            </button>
          </div>
        </div>
      </div>
    </aside>

    <!-- The side panel's "edit" opens the issue view popup (IssueDetailModal) in edit mode, so both
         share one editing host. The separate expand-edit overlay was removed. -->

    <!-- Status change: the status popup, then the 해결상태 popup when a done status needs one. -->
    <IssueStatusMenu
      ref="statusMenu"
      :anchor="menuAnchor"
      :open="!!menuOpen"
      :issue="menuIssue"
      @update:open="(v) => { if (!v) menuOpen = null }"
      @select="(s, r) => applyMenuStatus(s, r)"
    />

    <!-- ISS-19: assignee change popup (multi-select, the same headless anchor approach as the status popup) -->
    <HeaderFilter
      headless
      multiple
      :anchor="assigneeMenuAnchor"
      :open="!!assigneeMenuOpen"
      :model-value="currentMenuAssignees"
      :options="menuAssigneeOptions"
      :search-placeholder="t('views.headerFilter.searchPlaceholder')"
      @update:model-value="(v) => setAssignees(v as string[])"
      @update:open="(v) => { if (!v) assigneeMenuOpen = null }"
    >
      <template #item="{ opt }">
        <span v-if="opt.value === ''" class="inline-flex items-center justify-center w-[18px] h-[18px] rounded-full text-xs shrink-0 bg-neutral-100 text-neutral-600">—</span>
        <UserAvatar v-else :id="opt.value" :name="opt.label" :team-id="(opt as any).teamId || ''" :size="18" />
        <span class="ml-1.5 whitespace-nowrap">{{ opt.label }}</span>
      </template>
    </HeaderFilter>

    <!-- Detail Modal (expanded view) -->
    <IssueDetailModal
      v-if="modalIssue"
      :issue="modalIssue"
      :read-only="readOnly"
      :start-in-edit="modalStartInEdit"
      @close="closeModal"
      @filter-tag="(tag: string) => { setFilterTag(tag); closeModal() }"
      @switch-issue="(i) => (modalIssue = i)"
      @delete="(i) => {
        // the modal handles its own delete + close. here we only clean up the list/selected cache.
        if (selectedIssue?.id === i.id) selectedIssue = null;
        if (modalIssue?.id === i.id) modalIssue = null;
      }"
    />
    <ImageLightbox
      :src="lightboxSrc"
      :fileName="lightboxName"
      :contentType="lightboxType"
      @close="closeLightbox"
    />

    <!-- Create Modal (new issues only) -->
    <IssueRegisterModal
      v-if="formOpen"
      :issue="editTarget"
      :default-project-id="activeProject"
      @close="formOpen = false"
      @save="saveIssue"
    />

    <!-- CRM intake form (active project template === 'crm') -->
    <CrmTicketFormModal
      v-if="crmFormOpen"
      :issue="crmEditTarget"
      :project-id="activeProject"
      @close="crmFormOpen = false"
      @saved="crmFormOpen = false"
    />

    <!-- The xlsx export carries names, so it asks for a reason the server writes to the audit log. -->
    <PiiReasonModal
      v-if="exportReasonOpen"
      :title="t('privacy.exportIssuesTitle')"
      :hint="t('privacy.exportIssuesHint')"
      :confirm-label="t('views.issueListView.exportExcel')"
      :busy="exporting"
      @close="exportReasonOpen = false"
      @confirm="confirmExportExcel"
    />

    <IssueExportModal v-if="exportTarget" :issue="exportTarget" @close="exportTarget = null" />
    <IssueImportModal v-if="importOpen" :project-id="activeProject" @close="importOpen = false" @imported="onImported" />

    <!-- The work window behind the 작업상황 chip (IST-115-4) — no buttons of its own. -->
    <AgentActions
      v-if="workIssue && !readOnly"
      ref="workActions"
      :key="workIssue.id"
      headless
      :issue="{ id: workIssue.id, code: workIssue.code, title: workIssue.title, description: workIssue.description, type: workIssue.type, status: workIssue.status, parentId: workIssue.parentId }"
    />
  </div>
</template>

<script setup lang="ts">
import {
  ref,
  computed,
  onMounted,
  onBeforeUnmount,
  onUnmounted,
  watch,
  nextTick,
  inject,
  defineAsyncComponent,
  reactive,
} from "vue";
import { useI18n } from "vue-i18n";
import { getLocale } from "@/i18n";
import { useRoute, useRouter } from "vue-router";
import { useIssueStore } from "@/stores/issueStore";
import { useCrmStore } from "@/stores/crmStore";
import PiiReasonModal from "@/components/PiiReasonModal.vue";
import IssueExportModal from "@/components/IssueExportModal.vue";
import IssueImportModal from "@/components/IssueImportModal.vue";
import type { ImportResult } from "@/utils/itkTransfer";
import { useAuthStore } from "@/stores/authStore";
import { useOrgStore } from "@/stores/orgStore";
import type { Issue, IssueStatus } from "@/types/issue";
import {
  statusLabelMap,
  statusHexMap,
  statusCategoryMap,
  getStatusCategory,
  statusCategories as statusCategoryOrder,
  priorityLabelMap,
  typeLabelMap,
  statusToneMap,
  priorityToneMap,
  typeToneMap,
  formatShortDate,
  priorityIcon,
  statusCatIcon,
  categoryIcon,
  typeIcon,
  typeHexMap,
  resolutionLabelMap,
  resolutionHexMap,
  toIdList,
} from "@/utils/issue";
import ImageLightbox from "@/components/ImageLightbox.vue";
import { hasOpenModal } from "@/utils/modalStack";
import { hasToken, readToken } from "@/utils/windowSession";
import { getActiveOrgId } from "@/api/client";
import LoadingInline from "@/components/LoadingInline.vue";
import { actionIcon } from "@/utils/uiIcons";
import Skeleton from "@/components/Skeleton.vue";
import AutocompleteField from "@/components/AutocompleteField.vue";
import UserAvatar from "@/components/UserAvatar.vue";
import BusySlot from "@/components/BusySlot.vue";
import { useBusy } from "@/composables/useBusy";
import HeaderFilter from "@/components/HeaderFilter.vue";
import IssueStatusMenu from "@/components/IssueStatusMenu.vue";
import IssueStatusPill from "@/components/IssueStatusPill.vue";
import AssigneeFilter from "@/components/AssigneeFilter.vue";
import DateHeaderFilter from "@/components/DateHeaderFilter.vue";
import ProjectPicker from "@/components/ProjectPicker.vue";
import { useDialog } from "@/stores/dialogStore";

const dialog = useDialog();
const { checkWorkload } = useWorkloadCheck();
import { renderMarkup, sanitizeHtml, joinSplitTableRows } from "@/utils/jiraMarkup";
import FileAttachments from "@/components/FileAttachments.vue";
import SubIssueSection from "@/components/SubIssueSection.vue";
import IssueDetailContent from "@/components/IssueDetailContent.vue";
import AgentActions from "@/components/AgentActions.vue";
import MentionDropdown from "@/components/MentionDropdown.vue";
import { formatDate } from "@/i18n/format";
import { marked } from "marked";
import { useOpenIssue } from "@/composables/useOpenIssue";
import { useWorkloadCheck } from "@/composables/useWorkloadCheck";
import { useIssuePermission } from "@/composables/useIssuePermission";
import { useIssueViewStore } from "@/stores/issueViewStore";
import { agentCan } from "@/stores/agentTargetStore";
import { scanIssueStages, type IssueStage } from "@/utils/localAgent";

const IssueRegisterModal = defineAsyncComponent(
  () => import("@/components/IssueRegisterModal.vue")
);
const IssueDetailModal = defineAsyncComponent(
  () => import("@/components/IssueDetailModal.vue")
);
const CrmTicketFormModal = defineAsyncComponent(
  () => import("@/components/CrmTicketFormModal.vue")
);

const { t } = useI18n();
const issueStore = useIssueStore();
const authStore = useAuthStore();
const orgStore = useOrgStore();
const openUserProfile = inject<(name: string) => void>(
  "openUserProfile",
  () => {}
);
const naturalCompare = (a: string, b: string) => {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
};

const activeProject = ref("");

// convert activeProject from prefix (e.g. 'FON') to id when projects load late
watch(
  () => issueStore.projects.length,
  () => {
    if (!activeProject.value) return;
    const exists = issueStore.projects.some(
      (p) => p.id === activeProject.value
    );
    if (exists) return;
    const byPrefix = issueStore.projects.find(
      (p) =>
        p.prefix && p.prefix.toUpperCase() === activeProject.value.toUpperCase()
    );
    if (byPrefix) activeProject.value = byPrefix.id;
  }
);

const toolbarRef = ref<HTMLElement | null>(null);

const checkToolbarWrap = () => {
  const el = toolbarRef.value;
  if (!el) return;
  const children = Array.from(el.children) as HTMLElement[];
  if (children.length < 2) return;
  const firstTop = children[0]!.offsetTop;
  const lastTop = children[children.length - 1]!.offsetTop;
  el.classList.toggle("toolbar-wrapped", lastTop > firstTop);
};

let resizeObserver: ResizeObserver | null = null;
onMounted(() => {
  nextTick(() => {
    checkToolbarWrap();
    if (toolbarRef.value) {
      resizeObserver = new ResizeObserver(checkToolbarWrap);
      resizeObserver.observe(toolbarRef.value);
    }
  });
});
onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  document.removeEventListener("mousemove", onPanelResizeMove);
  document.removeEventListener("mouseup", onPanelResizeUp);
});

// side panel width drag resize
const PANEL_WIDTH_KEY = "it-detail-panel-width";
const panelWidth = ref(Number(localStorage.getItem(PANEL_WIDTH_KEY)) || 380);
let _resizeStartX = 0;
let _resizeStartW = 0;
function startPanelResize(e: MouseEvent) {
  _resizeStartX = e.clientX;
  _resizeStartW = panelWidth.value;
  document.body.style.userSelect = "none";
  document.addEventListener("mousemove", onPanelResizeMove);
  document.addEventListener("mouseup", onPanelResizeUp);
}
const MIN_LIST_WIDTH = 320;
function onPanelResizeMove(e: MouseEvent) {
  const delta = _resizeStartX - e.clientX;
  // ensure the list keeps at least MIN_LIST_WIDTH; resizer itself is ~4px.
  const wrap = document.querySelector(".page-layout") as HTMLElement | null;
  const wrapW = wrap?.clientWidth ?? window.innerWidth;
  const maxW = Math.max(280, wrapW - MIN_LIST_WIDTH - 16);
  panelWidth.value = Math.min(maxW, Math.max(280, _resizeStartW + delta));
}
function onPanelResizeUp() {
  document.body.style.userSelect = "";
  localStorage.setItem(PANEL_WIDTH_KEY, String(panelWidth.value));
  document.removeEventListener("mousemove", onPanelResizeMove);
  document.removeEventListener("mouseup", onPanelResizeUp);
}
function clampPanelToList() {
  const wrap = document.querySelector(".page-layout") as HTMLElement | null;
  const wrapW = wrap?.clientWidth ?? window.innerWidth;
  const maxW = Math.max(280, wrapW - MIN_LIST_WIDTH - 16);
  if (panelWidth.value > maxW) panelWidth.value = maxW;
}
onMounted(() => window.addEventListener("resize", clampPanelToList));
onUnmounted(() => window.removeEventListener("resize", clampPanelToList));
watch(activeProject, (projectId) => {
  // skip full project issue reload in server-paging mode (reloadServerPaged handles it)
  if (projectId) return;
});
const keyword = ref("");
const filterAssignee = ref<string[]>([]);
const relevantAssignees = computed(() => {
  if (activeProject.value)
    return issueStore.getAssigneesForProject(activeProject.value);
  const projIds = new Set(issueStore.userProjects.map((p) => p.id));
  const inProj = (a: any) =>
    (a.projectIds || []).some((pid: string) => projIds.has(pid));
  const list = (
    issueStore.isMasterUser
      ? issueStore.assignees
      : issueStore.assignees.filter(inProj)
  ).filter((a) => a.active !== false);
  return issueStore.sortAssigneesByAffinity(list);
});
const relevantReporterOptions = computed(() => {
  const meId = issueStore.currentAssignee?.id;
  const list = relevantAssignees.value;
  const me = meId ? list.find((a) => a.id === meId) : null;
  const rest = me ? list.filter((a) => a.id !== meId) : list;
  return (me ? [me, ...rest] : rest).map((a) => ({
    value: a.id,
    label: a.name,
    teamId: a.teamId,
  }));
});
const relevantAssigneeOptions = computed(() => [
  { value: "__none__", label: t("views.issueListView.unassigned") },
  ...relevantReporterOptions.value,
]);
// (assignee autocomplete delegated to AutocompleteField)
const filterType = ref<string[]>([]);
const filterPriority = ref<string[]>([]);
const filterTag = ref<string[]>([]);
const filterRelease = ref("");
const filterStatusCategory = ref<string[]>([]);
const isCatActive = (cat: string) => filterStatusCategory.value.includes(cat);
const toggleCatChip = (cat: string) => {
  const cur = filterStatusCategory.value;
  filterStatusCategory.value = cur.includes(cat)
    ? cur.filter((c) => c !== cat)
    : [...cur, cat];
};
const filterReporter = ref<string[]>([]);
// CRM column filters (channel / intake type / account) — multi-select arrays, sent to the server
// comma-joined.
const filterAccount = ref<string[]>([]);
const filterChannel = ref<string[]>([]);
const filterReception = ref<string[]>([]);
// Dashboard drill-down only (a single value in the URL). No UI filter for it.
const filterServiceType = ref("");
const filterResolution = ref("");
const filterCategoryMajor = ref("");
const filterMisjudged = ref(false);
const filterUnassigned = ref(false);
const filterOverdue = ref(false);
const filterDue = ref(false);
const filterCreatedThisWeek = ref(false);
// Date column header filters. DateHeaderFilter emits the half-open range [after, before)
// (before = the last included day + 1). buildServerParams converts it per field operator:
//   created/updated (timestamps): createdAfter(>=)/createdBefore(<), since(>=)/updatedBefore(<) — passed straight through
//   start (date; startBefore is inclusive <=): startAfter=after, startBefore=before − 1 day
//   end (date; endBefore is exclusive <): endAfter=after, endBefore=before — passed straight through
const filterCreatedAfter = ref("");
const filterCreatedBefore = ref("");
const filterUpdatedAfter = ref("");
const filterUpdatedBefore = ref("");
const filterStartAfter = ref("");
const filterStartBefore = ref("");
const filterEndAfter = ref("");
const filterEndBefore = ref("");
const createdFilterOpen = ref(false);
const updatedFilterOpen = ref(false);
const startFilterOpen = ref(false);
const endFilterOpen = ref(false);
// Add or subtract days on a YYYY-MM-DD string (in UTC), for buildServerParams' half-open conversion.
const addDaysYmd = (s: string, n: number) => {
  const d = new Date(s + "T00:00:00.000Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const statusCatFilterOpen = ref(false);
const typeFilterOpen = ref(false);
const priorityFilterOpen = ref(false);
const assigneeFilterOpen = ref(false);
const reporterFilterOpen = ref(false);
const toStatusOpt = (s: string) => ({ value: s, label: statusLabelMap[s] || s, color: statusHexMap[s] || "" });
// Column status filter, based on the active project.
const statusFilterOptions = computed(() => issueStore.statusesForProject(activeProject.value).map(toStatusOpt));
const filterStatus = ref<string[]>([]);
// Resolution (해결상태) column filter. Named apart from filterResolution, which is the CRM
// resolutionMethod taxonomy filter. "__none__" matches issues with no resolution set.
const filterIssueResolution = ref<string[]>([]);
const resolutionFilterOpen = ref(false);
// The column only exists on non-CRM projects, and only once the org has configured options —
// the same condition that turns the required-on-done rule on.
const showResolutionCol = computed(
  () => !isCrmProject.value && issueStore.resolutionOptions.length > 0
);
const resolutionFilterOptions = computed(() => [
  { value: "__none__", label: t("views.issueListView.colFilter.resolutionNone"), tone: "neutral" },
  ...issueStore.resolutionOptions.map((r) => ({
    value: r,
    label: resolutionLabelMap[r] || r,
    color: resolutionHexMap[r],
  })),
]);
const allStatusCategories = computed(() => {
  const cats = new Set<string>();
  for (const s of issueStore.statusOptions) {
    const cat = getStatusCategory(s);
    if (cat) cats.add(cat);
  }
  // preserve defined order (todo/in-progress/done)
  const ordered = (statusCategoryOrder as readonly string[]).filter((c) =>
    cats.has(c)
  );
  const extras = [...cats].filter(
    (c) => !(statusCategoryOrder as readonly string[]).includes(c)
  );
  return [...ordered, ...extras];
});
const releaseFilterOpen = ref(false);

const availableReleases = computed(() => {
  if (activeProject.value)
    return issueStore.teamReleases.filter(
      (r) => r.projectId === activeProject.value
    );
  const projectIds = new Set(issueStore.userProjects.map((p) => p.id));
  return issueStore.teamReleases.filter((r) => projectIds.has(r.projectId));
});
const releaseFilterOptions = computed(() => [
  {
    value: "__none__",
    label: t("views.issueListView.unassigned"),
    tone: "neutral",
  },
  ...availableReleases.value.map((r) => ({
    value: r.id,
    label: r.code,
    tone: "primary",
  })),
]);

// ── server paging state ──
const serverPaged = ref<{
  items: Issue[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
} | null>(null);
let serverReqSeq = 0;
const useServerPaging = computed(() => true);
const categoryClass = (cat: string) =>
  cat === "todo"
    ? "todo"
    : cat === "doing"
    ? "doing"
    : cat === "done"
    ? "done"
    : "other";
const catLabel = (cat: string) => {
  const cls = categoryClass(cat);
  return cls === "other" ? cat : t(`category.${cls}`);
};
const typeFilterOptions = computed(() =>
  issueStore.typeOptions.map((t) => ({
    value: t,
    label: typeLabelMap[t] || t,
    tone: typeToneMap[t],
  }))
);
const priorityFilterOptions = computed(() =>
  issueStore.priorityOptions.map((p) => ({
    value: p,
    label: priorityLabelMap[p] || p,
    tone: priorityToneMap[p],
  }))
);
// CRM column filter options, including the taxonomy color dot — channel, intake type and account.
const taxFilterOptions = (taxKey: string) =>
  (crmStore.taxonomy(taxKey)?.items || []).map((n) => ({
    value: n.key,
    label: typeof n.label === "string" ? n.label : (n.label?.ko || n.label?.en || n.key),
    color: n.color || "",
  }));
const channelFilterOptions = computed(() => taxFilterOptions("channel"));
const receptionFilterOptions = computed(() => taxFilterOptions("reception_type"));
const accountFilterOptions = computed(() =>
  crmStore.accounts.map((a) => ({ value: a.id, label: a.name }))
);
const tagFilterOptions = computed(() =>
  allTags.value.map((t) => ({ value: t, label: t, tone: "neutral" }))
);

const buildServerParams = () => {
  // status: combine filterStatus (detail) and filterStatusCategory (category) selections
  let statusList: string[] = [];
  if (filterStatus.value.length) {
    statusList = filterStatus.value;
  } else if (filterStatusCategory.value.length) {
    statusList = issueStore.statusOptions.filter((s) =>
      filterStatusCategory.value.includes(getStatusCategory(s) || "")
    );
  }
  const allStatusShown = !statusList.length;
  // on the all-tab, limit to projects visible to the user (based on current team/assignment)
  const projectIdParam =
    activeProject.value ||
    (issueStore.userProjects.length
      ? issueStore.userProjects.map((p) => p.id).join(",")
      : undefined);
  const today = new Date().toISOString().slice(0, 10);
  const soonDate = (() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return d.toISOString().slice(0, 10);
  })();
  const weekStart = (() => {
    const d = new Date();
    const day = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - day);
    return d.toISOString().slice(0, 10);
  })();
  const assigneeIds = [...filterAssignee.value];
  if (filterUnassigned.value && !assigneeIds.includes("__none__"))
    assigneeIds.push("__none__");
  const assigneeParam = assigneeIds.length ? assigneeIds.join(",") : undefined;
  let statusParam: string | undefined = !allStatusShown
    ? statusList.join(",")
    : undefined;
  if (filterOverdue.value || filterDue.value) {
    const nonDone: string[] = issueStore.statusOptions.filter(
      (s) => getStatusCategory(s) !== "done"
    );
    statusParam =
      (statusParam
        ? statusParam.split(",").filter((s) => nonDone.includes(s))
        : nonDone
      ).join(",") || undefined;
  }
  return {
    page: page.value,
    pageSize: perPage.value,
    q: keyword.value || undefined,
    includeSubIssues: (keyword.value || showSubInline.value) ? "true" : undefined,
    projectId: projectIdParam,
    assigneeId: assigneeParam,
    type: filterType.value.length ? filterType.value.join(",") : undefined,
    priority: filterPriority.value.length
      ? filterPriority.value.join(",")
      : undefined,
    status: statusParam,
    resolution: filterIssueResolution.value.length
      ? filterIssueResolution.value.join(",")
      : undefined,
    tag: filterTag.value.length ? filterTag.value.join(",") : undefined,
    releaseId: filterRelease.value || undefined,
    startAfter: filterStartAfter.value || undefined,
    startBefore: filterStartBefore.value
      ? addDaysYmd(filterStartBefore.value, -1) // startBefore is inclusive (<=), so step back to the last included day
      : undefined,
    endAfter: filterEndAfter.value || undefined,
    endBefore:
      filterEndBefore.value ||
      (filterOverdue.value ? today : filterDue.value ? soonDate : undefined),
    createdAfter:
      filterCreatedAfter.value ||
      (filterCreatedThisWeek.value ? weekStart : undefined),
    createdBefore: filterCreatedBefore.value || undefined,
    since: filterUpdatedAfter.value || undefined,
    updatedBefore: filterUpdatedBefore.value || undefined,
    sortBy: sortKey.value || undefined,
    sortOrder: sortKey.value ? sortDir.value : undefined,
    reporterId: filterReporter.value.length ? filterReporter.value.join(",") : undefined,
    accountId: filterAccount.value.length ? filterAccount.value.join(",") : undefined,
    channel: filterChannel.value.length ? filterChannel.value.join(",") : undefined,
    receptionType: filterReception.value.length ? filterReception.value.join(",") : undefined,
    serviceType: filterServiceType.value || undefined,
    resolutionMethod: filterResolution.value || undefined,
    categoryMajor: filterCategoryMajor.value || undefined,
    misjudged: filterMisjudged.value ? "1" : undefined,
  };
};

// list of tags in use on the current page of issues
const allTags = computed(() => {
  const set = new Set<string>();
  for (const i of serverPaged.value?.items || []) {
    for (const t of i.tags || []) set.add(t);
  }
  return [...set].sort();
});
const setFilterTag = (tag: string) => {
  if (filterTag.value.includes(tag))
    filterTag.value = filterTag.value.filter((t) => t !== tag);
  else filterTag.value = [...filterTag.value, tag];
};
const statusFilterKey = computed(
  () => `issueList-statusFilter-${authStore.currentUser?.userId || "default"}`
);
const statusVisible = ref<Record<string, boolean>>(
  (() => {
    const uid = hasToken() ? "temp" : "default";
    try {
      const saved = localStorage.getItem(`issueList-statusFilter-${uid}`);
      if (saved) return JSON.parse(saved);
    } catch {}
    return {};
  })()
);
// reload after userId is resolved
watch(
  () => authStore.currentUser?.userId,
  (uid) => {
    if (!uid) return;
    try {
      const saved = localStorage.getItem(`issueList-statusFilter-${uid}`);
      if (saved) {
        statusVisible.value = JSON.parse(saved);
        return;
      }
    } catch {}
    if (!Object.keys(statusVisible.value).length) {
      for (const s of issueStore.statusOptions) statusVisible.value[s] = true;
    }
  },
  { immediate: true }
);
if (!Object.keys(statusVisible.value).length) {
  for (const s of issueStore.statusOptions) statusVisible.value[s] = true;
}
watch(
  statusVisible,
  (v) => {
    localStorage.setItem(statusFilterKey.value, JSON.stringify(v));
  },
  { deep: true }
);

const statusColorMap: Record<string, string> = {
  neutral: "var(--neutral-400)",
  info: "var(--info-base)",
  primary: "var(--primary-500)",
  warning: "var(--warning-base)",
  success: "var(--success-base)",
  danger: "var(--danger-base)",
};
const getStatusColor = (status: string) =>
  statusHexMap[status] ||
  statusColorMap[statusToneMap[status as IssueStatus] ?? ""] ||
  "#8490a5";
const menuOpen = ref<string | null>(null);
const selectedIssue = ref<Issue | null>(null);
// Inputs for the side panel's agent buttons — same shape IssueDetailModal hands to AgentActions.
const panelParentIssue = computed(() =>
  selectedIssue.value?.parentId ? issueStore.getIssueById(selectedIssue.value.parentId) : null,
);
const panelAgentComments = computed(() =>
  (selectedIssue.value?.comments || []).map((c: any) => ({
    author: c.userName as string | undefined,
    body: (c.text || c.body || "") as string,
  })),
);
// clamp panelWidth when the side panel opens, so a saved width doesn't squeeze the list below MIN_LIST_WIDTH.
watch(
  () => !!selectedIssue.value,
  (open) => { if (open) nextTick(clampPanelToList); }
);
const panelRefreshing = ref(false);
const panelContentRef = ref<{ reload: () => Promise<void> } | null>(null);
const panelRefresh = async () => {
  if (panelRefreshing.value || !selectedIssue.value) return;
  panelRefreshing.value = true;
  const id = selectedIssue.value.id;
  try {
    await Promise.all([
      issueStore.refreshSingleIssue(id, selectedIssue.value.projectId),
      panelContentRef.value?.reload(),
    ]);
    // selectedIssue holds a snapshot, so without re-pointing it at the refreshed store record the
    // panel would keep rendering the stale body/comments.
    const fresh = issueStore.issues.find((i) => i.id === id);
    if (fresh && selectedIssue.value?.id === id) selectedIssue.value = fresh;
  } catch (e) {
    console.error(e);
  }
  setTimeout(() => {
    panelRefreshing.value = false;
  }, 500);
};
const renderedPanelDescription = computed(() =>
  renderMarkup(selectedIssue.value?.description || "")
);
watch(selectedIssue, () => {
  panelStatusOpen.value = false;
});
// prefer subIssueCount from the server response (attached to list responses).
// fall back to the in-memory child issue count if absent from cache or missing.
const subIssueCountMap = computed(() => {
  const counts = new Map<string, number>();
  for (const issue of issueStore.issues) {
    if (issue.parentId)
      counts.set(issue.parentId, (counts.get(issue.parentId) || 0) + 1);
  }
  return counts;
});
const getSubIssueCount = (parentId: string) => {
  const issue = issueStore.getIssueById(parentId);
  if (issue && typeof issue.subIssueCount === "number") return issue.subIssueCount;
  return subIssueCountMap.value.get(parentId) || 0;
};
// The list uses a slim response with no comment bodies, so the server-provided commentCount wins,
// falling back to the array length.
const getCommentCount = (issue: Issue) =>
  typeof issue.commentCount === "number"
    ? issue.commentCount
    : (issue.comments || []).length;
// Title badges show the icon alone for a single item and add the number only from 2 up.
// The empty text node is dropped by the inline-flex badge, so no stray gap remains.
const badgeCount = (n: number) => (n > 1 ? n : "");

// Count attachments grouped into images, documents and other (the list response includes attachments).
const DOC_EXTS = new Set(["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "csv"]);
const IMG_EXTS = new Set(["jpg", "jpeg", "png", "gif", "webp", "svg", "bmp"]);
const getAttachmentSummary = (issue: Issue) => {
  let image = 0,
    document = 0,
    other = 0;
  for (const att of issue.attachments || []) {
    const ct = att.contentType || "";
    const ext = (att.fileName.split(".").pop() || "").toLowerCase();
    if (ct.startsWith("image/") || IMG_EXTS.has(ext)) image++;
    else if (
      ct === "application/pdf" ||
      ct.startsWith("text/") ||
      /word|sheet|excel|presentation|powerpoint/.test(ct) ||
      DOC_EXTS.has(ext)
    )
      document++;
    else other++;
  }
  return { image, document, other };
};

const lightboxSrc = ref("");
const lightboxName = ref("");
const lightboxType = ref("");
const closeLightbox = () => {
  lightboxSrc.value = "";
  lightboxName.value = "";
  lightboxType.value = "";
};
const onDescClick = (e: MouseEvent) => {
  const target = e.target as HTMLElement;
  if (target.tagName === "IMG" && target.getAttribute("src")) {
    e.preventDefault();
    lightboxSrc.value = target.getAttribute("src")!;
    return;
  }
  if (target.tagName === "A" && target.getAttribute("href")) {
    e.preventDefault();
    window.open(target.getAttribute("href")!, "_blank");
  }
};

const panelStatusOpen = ref(false);
const togglePanelStatusMenu = () => {
  panelStatusOpen.value = !panelStatusOpen.value;
};
const setPanelStatus = (s: IssueStatus) => {
  if (!selectedIssue.value) return;
  panelStatusOpen.value = false;
  setStatus(selectedIssue.value.id, s);
};
const modalIssue = ref<Issue | null>(null);
// Whether to open the issue view popup (IssueDetailModal) in edit mode — the signal that folds the
// side panel's "edit" into the popup's editing flow.
const modalStartInEdit = ref(false);
// Query keys that the sidebar's my-due / my-todo / my-in-progress shortcuts set.
const MY_SHORTCUT_KEYS = new Set(["assignee", "statusCat", "due"]);
// 'auto' view mode: is the current list cheap to come back to? The plain listing and the sidebar
// shortcuts re-run one small fetch on back, so the page is fine. A filtered list or page 2+ would
// have to be rebuilt, so those stay in the popup with the list alive underneath.
const autoPrefersPage = () => {
  if (page.value > 1) return false;
  const q = buildQuery();
  // State that costs nothing extra on the way back, or that only reflects what is open right now.
  delete q.project;
  delete q.sort;
  delete q.dir;
  delete q.code;
  delete q.modal;
  const keys = Object.keys(q);
  if (!keys.length) return true;
  const me = authStore.currentUser?.userId;
  return !!me && q.assignee === me && keys.every((k) => MY_SHORTCUT_KEYS.has(k));
};
// Clicking the code opens the full view: the dedicated page in page mode, otherwise the existing
// modal. (Clicking the row still opens the side panel.)
const openIssue = useOpenIssue((i) => { modalStartInEdit.value = false; modalIssue.value = i }, autoPrefersPage);
const issueViewStore = useIssueViewStore();

// list responses are slim (no description/activities/comments/links). when the side panel/modal
// opens, re-fetch the single-item detail to enrich it to full. `links === undefined` marks a slim
// item — a full single-issue GET always sets links to an array (description is coerced to '' by
// normalizeIssue, so it can't distinguish slim from full).
const ensureFullIssue = async (issue: Issue | null) => {
  if (!issue || (issue as any).links !== undefined) return;
  try {
    await issueStore.refreshSingleIssue(issue.id, issue.projectId);
    const fresh = issueStore.issues.find((i) => i.id === issue.id);
    if (fresh) {
      if (selectedIssue.value?.id === issue.id) selectedIssue.value = fresh;
      if (modalIssue.value?.id === issue.id) modalIssue.value = fresh;
    }
  } catch (e) { /* ignore */ }
};
watch(() => selectedIssue.value?.id, () => { ensureFullIssue(selectedIssue.value); });
watch(() => modalIssue.value?.id, () => { ensureFullIssue(modalIssue.value); });

const panelMode = ref<"view" | "edit">("view");
// Side-panel editing was folded into the issue view popup (IssueDetailModal), so the panel itself
// has no edit form. This guard now only checks for an unsaved comment being written in the panel.
const hasUnsavedPanelComment = () => {
  if (panelCommentText.value.trim()) return true;
  if (panelCommentFiles.value.length) return true;
  if (panelEditingCommentId.value) return true;
  return false;
};
const confirmDiscardPanelEditIfDirty = async (): Promise<boolean> => {
  if (!hasUnsavedPanelComment()) return true;
  return dialog.confirm({
    message: t("views.issueDetailModal.discardComment"),
    danger: true,
    confirmLabel: t("views.issueDetailModal.discardConfirm"),
    cancelLabel: t("views.issueDetailModal.discardCancel"),
  });
};
const formOpen = ref(false);
const editTarget = ref<Issue | null>(null);
// CRM mode: when the active project's template === 'crm', use the dedicated intake form
// (CrmTicketFormModal).
const crmFormOpen = ref(false);
const crmEditTarget = ref<Issue | null>(null);
const isCrmProject = computed(
  () => issueStore.getProjectById(activeProject.value)?.template === "crm"
);
// CRM list: swap only the cell contents — type → channel, priority → intake type, reporter →
// account — while keeping the grid geometry.
const crmStore = useCrmStore();
const crmAccountName = (id?: string) =>
  id ? crmStore.accounts.find((a) => a.id === id)?.name || "—" : "—";
const crmTaxLabel = (taxKey: string, key?: string) => {
  if (!key) return "—";
  const tax = crmStore.taxonomy(taxKey);
  const n = (tax?.items || []).find((i) => i.key === key);
  if (!n) return key;
  return typeof n.label === "string" ? n.label : n.label?.ko || n.label?.en || key;
};
const crmTaxColor = (taxKey: string, key?: string) => {
  if (!key) return "";
  const tax = crmStore.taxonomy(taxKey);
  return (tax?.items || []).find((i) => i.key === key)?.color || "";
};
watch(isCrmProject, (v) => { if (v) { crmStore.loadAccounts(); crmStore.loadTaxonomies(); } }, { immediate: true });
const perPage = ref(20);
const page = ref(1);
const sortKey = ref("updatedAt");
const sortDir = ref<"asc" | "desc">("desc");

// whether to display sub-issues inline below their parent.
// when enabled, issues with a parentId are included in the main list and grouped in parent-child order after sorting.
const showSubInline = ref(localStorage.getItem("il-show-sub-inline") === "1");
watch(showSubInline, (v) => {
  localStorage.setItem("il-show-sub-inline", v ? "1" : "0");
});

// Per-parent expansion state for the sub-issue tree, toggled by the sub-issue badge next to the title.
// (Independent of the global "show sub-issues" mode (showSubInline), which still lists parents and
// children together in a flat list.)
const expandedParents = ref<Set<string>>(new Set());
const loadedChildParents = ref<Set<string>>(new Set());
// In the header's sub-issue mode, per-parent expansion is not applied — the server's flat ordering stands.
const isExpanded = (id: string) => !showSubInline.value && expandedParents.value.has(id);
const toggleExpand = async (issue: Issue) => {
  const id = issue.id;
  const next = new Set(expandedParents.value);
  if (next.has(id)) {
    next.delete(id);
    expandedParents.value = next;
    return;
  }
  next.add(id);
  expandedParents.value = next;
  // With server-side paging a sub-issue may not be on the current page, so expanding loads them
  // once and merges them into the store.
  if (!loadedChildParents.value.has(id)) {
    try {
      await issueStore.searchIssuesPaged({
        parentId: id,
        includeSubIssues: "true",
        pageSize: 100,
        page: 1,
      });
      loadedChildParents.value = new Set(loadedChildParents.value).add(id);
    } catch {
      /* on a load failure keep it expanded — an empty tree when there are no children */
    }
  }
};

const SORT_DESC_FIRST = new Set([
  "startDate",
  "endDate",
  "createdAt",
  "updatedAt",
]);
const toggleSort = (key: string) => {
  if (sortKey.value === key) {
    sortDir.value = sortDir.value === "asc" ? "desc" : "asc";
  } else {
    sortKey.value = key;
    sortDir.value = SORT_DESC_FIRST.has(key) ? "desc" : "asc";
  }
};

// (server paging loader declared before allTags, after filterTag)
const issuesLoading = ref(false);
const refreshing = ref(false);
const refreshList = async () => {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    await reloadServerPaged();
  } catch (e) {
    console.error(e);
  }
  setTimeout(() => {
    refreshing.value = false;
  }, 500);
};
// view:refresh event dispatched by the App.vue header refresh button → calls the local refreshList.
const onViewRefresh = () => { refreshList(); };
onMounted(() => window.addEventListener('view:refresh', onViewRefresh));
onUnmounted(() => window.removeEventListener('view:refresh', onViewRefresh));
// Liveness flag for the component. After unmount — for example when navigating from the public
// view to login tears down the shell and its Teleport — it stops a late async response from
// touching the dead instance's reactive state and raising an 'emitsOptions' error.
let isAlive = true;
const reloadServerPaged = async () => {
  if (!isAlive) return;
  const myReq = ++serverReqSeq;
  // if activeProject is still a prefix (e.g. 'FON'), hold off until it is converted to an id after projects load.
  // (passing a prefix to loadProjectIssuesPaged causes the backend requireProjectAccess to fail to match
  // regular member projectIds (UUID), resulting in a 403)
  if (activeProject.value && !issueStore.projects.some((p) => p.id === activeProject.value)) {
    return;
  }
  // on the "All" tab, wait until userProjects populate so projectIdParam is included in the first fetch.
  // The watcher on userProjects.length below will refire this once loadMeta completes.
  if (!activeProject.value && !issueStore.userProjects.length) {
    return;
  }
  issuesLoading.value = true;
  try {
    const params = buildServerParams();
    const res = activeProject.value
      ? await issueStore.loadProjectIssuesPaged(activeProject.value, params)
      : await issueStore.searchIssuesPaged(params);
    if (isAlive && myReq === serverReqSeq) serverPaged.value = res;
  } catch (e) {
    console.error("Failed to load paged issues:", e);
  } finally {
    if (isAlive && myReq === serverReqSeq) issuesLoading.value = false;
  }
};

// The column header filter popups are mutually exclusive — opening one closes the rest.
// (The trigger buttons use click.stop, so an outside click alone would not close them; this is
// handled explicitly.)
const colFilterOpenRefs = [
  typeFilterOpen, priorityFilterOpen, statusCatFilterOpen, assigneeFilterOpen,
  reporterFilterOpen, releaseFilterOpen, createdFilterOpen, updatedFilterOpen,
  startFilterOpen, endFilterOpen,
];
watch(colFilterOpenRefs, (vals, old) => {
  const opened = vals.findIndex((v, i) => v && !old[i]);
  if (opened === -1) return;
  colFilterOpenRefs.forEach((r, i) => { if (i !== opened) r.value = false; });
});

watch(
  [
    activeProject,
    keyword,
    filterAssignee,
    filterType,
    filterPriority,
    filterTag,
    filterRelease,
    filterStatusCategory,
    filterStatus,
    filterIssueResolution,
    filterReporter,
    filterAccount,
    filterChannel,
    filterReception,
    filterServiceType,
    filterResolution,
    filterCategoryMajor,
    filterMisjudged,
    filterUnassigned,
    filterOverdue,
    filterDue,
    filterCreatedThisWeek,
    filterCreatedAfter,
    filterCreatedBefore,
    filterUpdatedAfter,
    filterUpdatedBefore,
    filterStartAfter,
    filterStartBefore,
    filterEndAfter,
    filterEndBefore,
    statusVisible,
    sortKey,
    sortDir,
    page,
    perPage,
    showSubInline,
    () => issueStore.userProjects.length,
  ],
  () => {
    reloadServerPaged();
  },
  { deep: true }
);
watch(
  () => issueStore.issueMutationCount,
  () => {
    reloadServerPaged();
    // also update the issue currently open in the side panel/modal to its latest version
    if (selectedIssue.value) {
      const fresh = issueStore.issues.find(
        (i) => i.id === selectedIssue.value!.id
      );
      if (fresh) selectedIssue.value = fresh;
    }
    if (modalIssue.value) {
      const fresh = issueStore.issues.find(
        (i) => i.id === modalIssue.value!.id
      );
      if (fresh) modalIssue.value = fresh;
    }
  }
);

const route = useRoute();
const router = useRouter();

// Whether this is the anonymous (logged-out) read-only public view — the /public/:prefix route
// (meta.readOnly).
// When on, the create/edit/delete/status-change/comment/profile-navigation UI is hidden and the
// store routes data through /api/public/*.
// route.meta.readOnly covers the single-project public route (/public/:prefix); issueStore.readOnly
// covers org-wide anonymous access on the normal routes.
const readOnly = computed(() => route.meta.readOnly === true || issueStore.readOnly);
const { canEditIssue, canDeleteIssue } = useIssuePermission();
// Row/panel edit controls: public mode or no edit rights on that issue (IST-72) hides them.
const canEditRow = (issue: Issue | null | undefined) => !readOnly.value && canEditIssue(issue);
// Delete is narrower than edit — team members edit, only the leader deletes others' issues (IST-95).
const canDeleteRow = (issue: Issue | null | undefined) => !readOnly.value && canDeleteIssue(issue);

// Teleport-readiness flag for the header project slot (.header-project-slot) — teleport only once
// the target exists in the DOM.
const headerSlotReady = ref(false);
onMounted(async () => {
  for (let i = 0; i < 10; i++) {
    if (typeof document !== "undefined" && document.querySelector(".header-project-slot")) break;
    await nextTick();
  }
  if (isAlive) headerSlotReady.value = true;
});

// Fetch a single issue by code — in read-only mode this routes to the public endpoint, since the
// authenticated /issues/:code returns 401 for anonymous callers.
const fetchIssueByCode = async (code: string): Promise<any> => {
  const { get } = await import("@/api/client");
  const path = readOnly.value
    ? `/public/issues/${encodeURIComponent(code)}`
    : `/issues/${encodeURIComponent(code)}`;
  return get<any>(path);
};

// ── URL query ↔ filter sync ──
let syncingFromUrl = false;
let ignoreNextRouteChange = false;

const buildQuery = () => {
  const q: Record<string, string> = {};
  if (activeProject.value) {
    const proj = issueStore.projects.find((p) => p.id === activeProject.value);
    q.project = proj?.prefix || activeProject.value;
  }
  if (keyword.value) q.q = keyword.value;
  if (filterType.value.length) q.type = filterType.value.join(",");
  if (filterPriority.value.length) q.priority = filterPriority.value.join(",");
  if (filterAssignee.value.length) q.assignee = filterAssignee.value.join(",");
  if (filterTag.value.length) q.tag = filterTag.value.join(",");
  if (filterRelease.value) q.release = filterRelease.value;
  if (filterStatusCategory.value.length)
    q.statusCat = filterStatusCategory.value.join(",");
  if (filterStatus.value.length) q.statusDetail = filterStatus.value.join(",");
  if (filterIssueResolution.value.length) q.resolution = filterIssueResolution.value.join(",");
  if (filterReporter.value.length) q.reporterId = filterReporter.value.join(",");
  if (filterAccount.value.length) q.accountId = filterAccount.value.join(",");
  if (filterChannel.value.length) q.channel = filterChannel.value.join(",");
  if (filterReception.value.length) q.receptionType = filterReception.value.join(",");
  if (filterServiceType.value) q.serviceType = filterServiceType.value;
  if (filterResolution.value) q.resolutionMethod = filterResolution.value;
  if (filterCategoryMajor.value) q.categoryMajor = filterCategoryMajor.value;
  if (filterMisjudged.value) q.misjudged = "1";
  if (filterUnassigned.value) q.unassigned = "1";
  if (filterOverdue.value) q.overdue = "1";
  if (filterDue.value) q.due = "1";
  if (filterCreatedThisWeek.value) q.createdThisWeek = "1";
  if (filterCreatedAfter.value) q.createdAfter = filterCreatedAfter.value;
  if (filterCreatedBefore.value) q.createdBefore = filterCreatedBefore.value;
  if (filterUpdatedAfter.value) q.updatedAfter = filterUpdatedAfter.value;
  if (filterUpdatedBefore.value) q.updatedBefore = filterUpdatedBefore.value;
  if (filterStartAfter.value) q.startAfter = filterStartAfter.value;
  if (filterStartBefore.value) q.startBefore = filterStartBefore.value;
  if (filterEndAfter.value) q.endAfter = filterEndAfter.value;
  if (filterEndBefore.value) q.endBefore = filterEndBefore.value;
  if (sortKey.value) {
    q.sort = sortKey.value;
    q.dir = sortDir.value;
  }
  // include only hidden status values in the URL
  const hidden = Object.entries(statusVisible.value)
    .filter(([, v]) => v === false)
    .map(([k]) => k);
  if (hidden.length) q.hiddenStatus = hidden.join(",");
  if (modalIssue.value) {
    q.code = modalIssue.value.code;
    q.modal = "1";
  } else if (selectedIssue.value) {
    q.code = selectedIssue.value.code;
  }
  return q;
};

const applyUrlFilters = () => {
  syncingFromUrl = true;
  const q = route.query;
  if (q.project) {
    const raw = q.project as string;
    const byPrefix = issueStore.projects.find(
      (p) => p.prefix && p.prefix.toUpperCase() === raw.toUpperCase()
    );
    activeProject.value = byPrefix ? byPrefix.id : raw;
  }
  if (q.q) keyword.value = q.q as string;
  if (q.type) filterType.value = String(q.type).split(",").filter(Boolean);
  if (q.priority)
    filterPriority.value = String(q.priority).split(",").filter(Boolean);
  if (q.assignee)
    filterAssignee.value = String(q.assignee).split(",").filter(Boolean);
  if (q.tag) filterTag.value = String(q.tag).split(",").filter(Boolean);
  if (q.release) filterRelease.value = q.release as string;
  if (q.statusCat)
    filterStatusCategory.value = String(q.statusCat).split(",").filter(Boolean);
  if (q.statusDetail)
    filterStatus.value = String(q.statusDetail).split(",").filter(Boolean);
  if (q.resolution)
    filterIssueResolution.value = String(q.resolution).split(",").filter(Boolean);
  if (q.reporterId)
    filterReporter.value = String(q.reporterId).split(",").filter(Boolean);
  filterAccount.value = q.accountId ? String(q.accountId).split(",").filter(Boolean) : [];
  filterChannel.value = q.channel ? String(q.channel).split(",").filter(Boolean) : [];
  filterReception.value = q.receptionType ? String(q.receptionType).split(",").filter(Boolean) : [];
  filterServiceType.value = (q.serviceType as string) || "";
  filterResolution.value = (q.resolutionMethod as string) || "";
  filterCategoryMajor.value = (q.categoryMajor as string) || "";
  filterMisjudged.value = q.misjudged === "1";
  filterUnassigned.value = q.unassigned === "1";
  filterOverdue.value = q.overdue === "1";
  filterDue.value = q.due === "1";
  filterCreatedThisWeek.value = q.createdThisWeek === "1";
  filterCreatedAfter.value = (q.createdAfter as string) || "";
  filterCreatedBefore.value = (q.createdBefore as string) || "";
  filterUpdatedAfter.value = (q.updatedAfter as string) || "";
  filterUpdatedBefore.value = (q.updatedBefore as string) || "";
  filterStartAfter.value = (q.startAfter as string) || "";
  filterStartBefore.value = (q.startBefore as string) || "";
  filterEndAfter.value = (q.endAfter as string) || "";
  filterEndBefore.value = (q.endBefore as string) || "";
  if (q.sort) {
    sortKey.value = q.sort as string;
    sortDir.value = (q.dir as "asc" | "desc") || "asc";
  }
  if (q.hiddenStatus) {
    const hiddenSet = new Set((q.hiddenStatus as string).split(","));
    for (const s of issueStore.statusOptions)
      statusVisible.value[s] = !hiddenSet.has(s);
  }
  nextTick(() => {
    syncingFromUrl = false;
  });
};

const syncFiltersToUrl = () => {
  if (syncingFromUrl) return;
  ignoreNextRouteChange = true;
  router.replace({ query: buildQuery() });
};

watch(
  [
    activeProject,
    keyword,
    filterType,
    filterPriority,
    filterAssignee,
    filterTag,
    filterRelease,
    filterStatusCategory,
    filterStatus,
    filterIssueResolution,
    filterReporter,
    filterAccount,
    filterChannel,
    filterReception,
    filterServiceType,
    filterResolution,
    filterCategoryMajor,
    filterMisjudged,
    filterUnassigned,
    filterOverdue,
    filterDue,
    filterCreatedThisWeek,
    filterCreatedAfter,
    filterCreatedBefore,
    filterUpdatedAfter,
    filterUpdatedBefore,
    filterStartAfter,
    filterStartBefore,
    filterEndAfter,
    filterEndBefore,
    sortKey,
    sortDir,
    statusVisible,
  ],
  syncFiltersToUrl,
  { deep: true }
);

const onKeydown = (e: KeyboardEvent) => {
  if (e.key !== "Escape") return;
  // Yield ESC to any modal layered on top.
  // - modalIssue (IssueDetailModal) handles it with its own stopPropagation.
  // - When something sits on modalStack — an attachment preview (ImageLightbox), say — the side
  //   panel stays open.
  if (modalIssue.value || hasOpenModal()) return;
  e.stopPropagation();
  if (panelMode.value === "edit") {
    cancelEdit();
    return;
  }
  if (formOpen.value) {
    formOpen.value = false;
    return;
  }
  if (selectedIssue.value) {
    deselectIssue();
    return;
  }
};

onMounted(async () => {
  document.addEventListener("click", closeMenu);
  window.addEventListener("keydown", onKeydown);
  // Anonymous public mode: the authenticated meta (App.bootAfterLogin) never runs, so the public
  // bootstrap is loaded here and the active project is pinned to the URL prefix. A private or
  // missing project simply leaves an empty list.
  if (readOnly.value) {
    const prefix = String(route.params.prefix || "");
    const orgSlug = typeof route.params.orgSlug === "string" ? route.params.orgSlug : "";
    // The router guard preloads the public meta; this only fills in when it is missing, e.g. after
    // a direct refresh.
    if (issueStore.publicPrefix !== prefix || !issueStore.projects.length) {
      try { await issueStore.loadPublicMeta(prefix, orgSlug); } catch { /* blank screen */ }
    }
    const proj = issueStore.projects.find((p) => (p.prefix || "").toUpperCase() === prefix.toUpperCase());
    activeProject.value = proj?.id || "";
  }
  // restore filters from URL query then do the first paged fetch (prevents flash of unfiltered state)
  applyUrlFilters();
  await nextTick();
  reloadServerPaged();
  // On first entry a ?code= is restored: as a popup when modal=1 (or on a narrow screen), and as
  // the side panel otherwise.
  // (Expanding from the side panel to the page and then going back leaves only ?code=; this used
  // to always reopen as a popup. Fixed by matching the route.query watcher's branching.)
  const qcode = route.query.code as string;
  if (qcode) {
    try {
      const issue = await fetchIssueByCode(qcode);
      if (issue) {
        if (route.query.modal === "1" || isNarrow()) {
          modalIssue.value = issue;
        } else {
          selectedIssue.value = issue;
          panelMode.value = "view";
        }
      }
    } catch (e) {
      /* ignore */
    }
  }
});
onBeforeUnmount(() => {
  isAlive = false;
  document.removeEventListener("click", closeMenu);
  window.removeEventListener("keydown", onKeydown);
});

// close popup on back navigation (sub-issue navigation is handled in IssueDetailModal)
watch(modalIssue, (val, old) => {
  if (val && !old) history.pushState({ modal: true }, "");
  syncFiltersToUrl();
});

// detect URL query changes (external changes only, e.g. back navigation)
watch(
  () => route.query,
  async (q) => {
    if (ignoreNextRouteChange) {
      ignoreNextRouteChange = false;
      return;
    }
    // project — public mode keeps the active project pinned by the URL prefix, so no project query param.
    if (!readOnly.value) activeProject.value = (q.project as string) || "";
    // code
    if (q.code) {
      const forceModal = q.modal === "1";
      try {
        const issue = await fetchIssueByCode(String(q.code));
        if (issue) {
          if (forceModal || isNarrow()) {
            modalIssue.value = issue;
          } else {
            selectedIssue.value = issue;
            panelMode.value = "view";
          }
        }
      } catch (e) {
        /* ignore */
      }
    } else {
      selectedIssue.value = null;
    }
    // restore filters
    applyUrlFilters();
  }
);

const menuAnchor = ref<HTMLElement | null>(null);
const menuIssueId = ref("");
const closeMenu = () => {
  menuOpen.value = null;
  summaryMenuOpen.value = false;
  releaseFilterOpen.value = false;
  statusCatFilterOpen.value = false;
  typeFilterOpen.value = false;
  priorityFilterOpen.value = false;
  assigneeFilterOpen.value = false;
  reporterFilterOpen.value = false;
};
const toggleMenu = (id: string, event: MouseEvent) => {
  if (readOnly.value) return; // public mode disables the status-change menu
  if (menuOpen.value === id) {
    menuOpen.value = null;
    return;
  }
  menuAnchor.value = event.currentTarget as HTMLElement;
  menuIssueId.value = id;
  menuOpen.value = id;
};
const patchLocalItem = (id: string, updates: Partial<Issue>) => {
  // immediately reflect in serverPaged items
  if (serverPaged.value) {
    serverPaged.value = {
      ...serverPaged.value,
      items: serverPaged.value.items.map((i) =>
        i.id === id ? ({ ...i, ...updates } as Issue) : i
      ),
    };
  }
  // also reflect in store
  issueStore.patchIssueLocal(id, updates);
};
// Moving into a done status needs a 해결상태 — the server rejects the update with
// RESOLUTION_REQUIRED otherwise, which the optimistic row update used to hide: the row showed the
// new status while the server kept the old one. So ask for it first, in one more popup.
const findRow = (id: string): Issue | null =>
  issueStore.issues.find((i) => i.id === id) ||
  ((serverPaged.value?.items.find((i) => i.id === id) as Issue | undefined) ?? null);

const applyStatus = (issue: Issue, s: string, resolution?: string) => {
  const updates = { status: s as IssueStatus, ...(resolution ? { resolution } : {}) } as Partial<Issue>;
  const before = { status: issue.status, resolution: issue.resolution } as Partial<Issue>;
  patchLocalItem(issue.id, updates);
  if (selectedIssue.value?.id === issue.id) {
    selectedIssue.value = { ...selectedIssue.value, ...updates } as Issue;
  }
  issueStore.updateIssue(issue.id, updates, issue.projectId).catch((e) => {
    // The server kept the old value, so put the row back rather than leaving it lying.
    patchLocalItem(issue.id, before);
    if (selectedIssue.value?.id === issue.id) {
      selectedIssue.value = { ...selectedIssue.value, ...before } as Issue;
    }
    console.error(e);
  });
};

// The row the status menu is for. It stays set after the status popup closes, so the 해결상태 step
// that may follow still knows which issue it belongs to.
const menuIssue = computed(() => findRow(menuIssueId.value));
const statusMenu = ref<InstanceType<typeof IssueStatusMenu> | null>(null);
const applyMenuStatus = (s: string, resolution?: string) => {
  const issue = findRow(menuIssueId.value);
  if (issue) applyStatus(issue, s, resolution);
};

/** A status picked outside the row menu (the side panel) still goes through the 해결상태 step. */
const setStatus = async (id: string, s: string) => {
  menuOpen.value = null;
  menuIssueId.value = id;
  await nextTick();
  statusMenu.value?.choose(s);
};

// ── ISS-19: inline assignee selection from the list, reusing the same headless anchored popup as status editing ──
const assigneeMenuOpen = ref<string | null>(null);
const assigneeMenuAnchor = ref<HTMLElement | null>(null);
const assigneeMenuIssue = computed(() =>
  assigneeMenuOpen.value
    ? issueStore.issues.find((i) => i.id === assigneeMenuOpen.value) || null
    : null
);
const currentMenuAssignees = computed<string[]>(() =>
  assigneeMenuIssue.value ? assigneeIdsOf(assigneeMenuIssue.value) : []
);
const menuAssigneeOptions = computed<{ value: string; label: string; teamId?: string }[]>(() => {
  const it = assigneeMenuIssue.value;
  if (!it) return [];
  return issueStore
    .getAssigneesForProject(it.projectId)
    .map((a) => ({ value: a.id, label: a.name, teamId: a.teamId || "" }));
});
const toggleAssigneeMenu = (id: string, event: MouseEvent) => {
  if (readOnly.value) return;
  if (assigneeMenuOpen.value === id) {
    assigneeMenuOpen.value = null;
    return;
  }
  assigneeMenuAnchor.value = event.currentTarget as HTMLElement;
  assigneeMenuOpen.value = id;
};
// IST-65: newly added assignees go through the daily workload check first. Nothing is patched
// before the confirm, so a cancel leaves the row (and the menu, which reads the issue) on the old assignees.
const setAssignees = async (ids: string[]) => {
  const it = assigneeMenuIssue.value;
  if (!it) return;
  assigneeMenuOpen.value = null;
  const prev = assigneeIdsOf(it);
  const added = ids.filter((id) => !prev.includes(id));
  const res = added.length ? await checkWorkload({ ...it, assigneeIds: ids }, added) : null;
  if (res === false) return;
  const updates = { assigneeIds: ids, assigneeId: ids[0] || "", ...(res?.dates || {}) } as Partial<Issue>;
  patchLocalItem(it.id, updates);
  issueStore.updateIssue(it.id, updates, it.projectId)
    .then(() => res?.apply({ issueId: it.id, code: it.code, title: it.title }))
    .catch(console.error);
};

// ── Copy a summary of the issues currently on screen ──
// The levels are cumulative: pick how much detail the pasted text carries. Scope is the visible
// page, matching what the user is looking at (the xlsx export below covers the whole result set).
const SUMMARY_LEVELS = [1, 2, 3, 4] as const;
const summaryMenuOpen = ref(false);
const summaryCopied = ref(false);
const summaryDate = (d?: string) => (d ? String(d).slice(0, 10) : "");
const copySummary = async (level: number) => {
  summaryMenuOpen.value = false;
  const lines = pagedIssues.value.map((i) => {
    const cols = [`[${i.code}] ${i.title}`];
    if (level >= 2) {
      cols.push(priorityLabelMap[i.priority] || i.priority);
      cols.push(statusLabelMap[i.status] || i.status);
    }
    if (level >= 3) {
      cols.push(i.assigneeId ? issueStore.getAssigneeName(i.assigneeId) : "-");
      cols.push(summaryDate(issueStore.getReleaseById(i.releaseId)?.scheduledDate) || "-");
    }
    if (level >= 4) {
      cols.push(`${summaryDate(i.startDate) || "-"} ~ ${summaryDate(i.endDate) || "-"}`);
    }
    return cols.join(" | ");
  });
  if (!lines.length) return;
  try {
    await navigator.clipboard.writeText(lines.join("\n"));
    summaryCopied.value = true;
    setTimeout(() => { summaryCopied.value = false; }, 1500);
  } catch { /* clipboard unavailable */ }
};

// ── ISS-23: download the issue list as Excel (xlsx) using the current search filters ──
// Reuses the same buildServerParams as searchIssuesPaged (minus page/pageSize) so the server
// generates the full result set as xlsx.
// It bypasses the api client, so the Authorization and X-Org-Id headers are attached by hand to
// preserve the org scope.
const exporting = ref(false);
// The workbook carries assignee and reporter names — and for support projects a whole customer ticket
// history — so the download goes through the reason prompt and the server records it.
const exportReasonOpen = ref(false);
const exportTarget = ref<Issue | null>(null);
const importOpen = ref(false);
const onImported = async (result: ImportResult) => {
  importOpen.value = false;
  issueStore.bumpIssueMutation();
  const left = result.skippedFiles.map((f) => f.name).join(", ");
  await dialog.alert({
    message: t("views.issueTransfer.importedDone", { code: result.root.code }) + (left ? ` ${t("views.issueTransfer.importedWithout", { names: left })}` : ""),
  });
};
const exportExcel = () => {
  if (exporting.value) return;
  exportReasonOpen.value = true;
};
const confirmExportExcel = async ({ reason }: { reason: string }) => {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const params = buildServerParams();
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v === undefined || v === null || v === "" || k === "page" || k === "pageSize") return;
      qs.set(k, String(v));
    });
    qs.set("reason", reason);
    const base = import.meta.env.VITE_API_URL || "http://localhost:4000/api";
    const headers: Record<string, string> = { "Accept-Language": getLocale() };
    const token = readToken();
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const orgId = getActiveOrgId();
    if (orgId) headers["X-Org-Id"] = orgId;
    const res = await fetch(`${base}/manage/issues/export?${qs.toString()}`, { headers });
    if (!res.ok) throw new Error(`export failed: ${res.status}`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `issues_${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    exportReasonOpen.value = false;
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t("privacy.exportFailed") });
  } finally {
    exporting.value = false;
  }
};

const codeCopied = ref(false);
const copyCode = () => {
  if (!selectedIssue.value) return;
  navigator.clipboard.writeText(selectedIssue.value.code).then(() => {
    codeCopied.value = true;
    setTimeout(() => {
      codeCopied.value = false;
    }, 2000);
  });
};
const linkCopied = ref(false);
const copyLink = () => {
  if (!selectedIssue.value) return;
  const slug = orgStore.activeSlug;
  const url = slug
    ? `${window.location.origin}/${slug}/issue/${selectedIssue.value.code}`
    : `${window.location.origin}/issue/${selectedIssue.value.code}`;
  navigator.clipboard.writeText(url).then(() => {
    linkCopied.value = true;
    setTimeout(() => {
      linkCopied.value = false;
    }, 2000);
  });
};

const panelRef = ref<HTMLElement | null>(null);
const isNarrow = () => {
  if (window.innerWidth <= 768) return true;
  const w = panelRef.value?.getBoundingClientRect().width || 0;
  return w > 0 && w <= 800;
};
const isMobile = () => isNarrow();

const selectIssue = async (issue: Issue) => {
  // Clicking an issue already open in the side panel expands it, following the view-mode setting —
  // the popup in modal mode, the page otherwise.
  // In page mode openIssue does a router.push, so this returns immediately to keep the
  // router.replace in syncFiltersToUrl below from overwriting that navigation. (In modal mode the
  // modalIssue watcher syncs the URL.)
  if (selectedIssue.value?.id === issue.id) {
    openIssue(issue);
    return;
  } else if (selectedIssue.value) {
    // confirm unsaved changes when navigating to another issue in edit mode
    if (!(await confirmDiscardPanelEditIfDirty())) return;
    selectedIssue.value = issue;
    panelMode.value = "view";
  } else if (isNarrow()) {
    openIssue(issue);
    return;
  } else {
    selectedIssue.value = issue;
    panelMode.value = "view";
  }
  syncFiltersToUrl();
};

const deselectIssue = async () => {
  if (!(await confirmDiscardPanelEditIfDirty())) return;
  selectedIssue.value = null;
  syncFiltersToUrl();
};

const openModal = () => {
  if (!selectedIssue.value) return;
  openIssue(selectedIssue.value);
};
const closeModal = () => {
  // the modal may have made edits, so refresh the panel detail to the latest version
  if (modalIssue.value && selectedIssue.value?.id === modalIssue.value.id) {
    selectedIssue.value = issueStore.getIssueById(modalIssue.value.id) ?? null;
  }
  modalIssue.value = null;
  modalStartInEdit.value = false;
};

const openParentIssue = async (parentId: string) => {
  const parent = issueStore.getIssueById(parentId);
  if (parent) {
    await selectIssue(parent);
    openModal();
  }
};

const onPanelOpenParent = async (parent: Issue) => {
  await selectIssue(parent);
  openModal();
};
const onPanelOpenSubIssue = (sub: Issue) => {
  openIssue(sub);
};
const onPanelNavigateByCode = async (code: string) => {
  try {
    const issue = await fetchIssueByCode(code);
    if (!issue) return;
    if (isNarrow()) {
      openIssue(issue);
    } else {
      selectedIssue.value = issue;
      panelMode.value = "view";
    }
  } catch {
    /* ignore */
  }
};

const openCreate = () => {
  // Page mode navigates to the create page, passing the active project's prefix and remembering
  // where to return in the list.
  // For a CRM project, that page shows the dedicated intake form inline.
  if (issueViewStore.mode === "page") {
    const proj = issueStore.getProjectById(activeProject.value);
    const query = { ...route.query };
    delete query.code;
    delete query.modal;
    issueViewStore.rememberListReturn({ path: route.path, query });
    router.push({ name: "issue-create", query: proj?.prefix ? { project: proj.prefix } : {} });
    return;
  }
  // Popup mode — a CRM project uses the dedicated intake form, but only when an active project is set.
  if (isCrmProject.value && activeProject.value) {
    crmEditTarget.value = null;
    crmFormOpen.value = true;
    return;
  }
  editTarget.value = null;
  formOpen.value = true;
};
const startEdit = () => {
  if (!selectedIssue.value) return;
  // Page mode navigates to the detail page and edits there. Otherwise the issue view popup
  // (IssueDetailModal) opens in edit mode — reusing the view popup's host instead of a separate
  // edit overlay, so both share one editing host.
  // CRM tickets behave the same: the detail host mounts the CRM intake form inline, so the mode
  // carries over unchanged.
  if (issueViewStore.mode === "page") {
    openIssue(selectedIssue.value, { forcePage: true, edit: true });
    return;
  }
  // In popup mode a CRM ticket opens the dedicated intake-form popup.
  if (issueStore.getProjectById(selectedIssue.value.projectId)?.template === "crm") {
    crmEditTarget.value = selectedIssue.value;
    crmFormOpen.value = true;
    return;
  }
  modalStartInEdit.value = true;
  modalIssue.value = selectedIssue.value;
};
const cancelEdit = async () => {
  if (!(await confirmDiscardPanelEditIfDirty())) return;
  panelMode.value = "view";
};
const saveIssue = async (_payload: any, id?: string) => {
  if (id && selectedIssue.value) {
    const original = issueStore.getIssueById(id);
    // handle manual code change only when the project has not changed (backend regenerates code on project change)
    const projectChanged =
      original && selectedIssue.value.projectId !== original.projectId;
    if (
      !projectChanged &&
      original &&
      selectedIssue.value.code &&
      selectedIssue.value.code !== original.code
    ) {
      await issueStore.updateIssue(id, {
        code: selectedIssue.value.code,
      } as any);
    }
    const updated = issueStore.getIssueById(id) ?? null;
    selectedIssue.value = updated;
    if (modalIssue.value) modalIssue.value = updated;
    panelMode.value = "view";
  }
  formOpen.value = false;
};
const removeIssue = async (issue: Issue) => {
  const subCount = getSubIssueCount(issue.id);
  const msg = subCount
    ? t("views.issueListView.delete.withSubs", {
        code: issue.code,
        title: issue.title,
        n: subCount,
      })
    : t("views.issueListView.delete.single", {
        code: issue.code,
        title: issue.title,
      });
  if (await dialog.confirm({ message: msg, danger: true })) {
    issueStore.deleteIssue(issue.id, issue.projectId);
    if (selectedIssue.value?.id === issue.id) selectedIssue.value = null;
    if (modalIssue.value?.id === issue.id) modalIssue.value = null;
  }
};

const panelCommentText = ref("");
// IST-99: the send button's icon slot shows the spinner, then a check (BusySlot).
const busy = useBusy();
const panelCommentSubmitting = computed(() => busy.is("panelComment"));
const panelCommentTextarea = ref<HTMLTextAreaElement | null>(null);
const panelCommentFiles = ref<File[]>([]);
// Shared size/count check for the picker and drag-and-drop.
const addPanelCommentFiles = (files: File[]) => {
  if (!files.length) return;
  if (files.some((f) => f.size > 3145728)) {
    dialog.alert({ message: t("views.issueListView.alerts.attachLimit3MB") });
    return;
  }
  if (panelCommentFiles.value.length + files.length > 10) {
    dialog.alert({ message: t("views.issueListView.alerts.attachMaxCount") });
    return;
  }
  panelCommentFiles.value.push(...files);
};
const onPanelCommentFiles = (e: Event) => {
  const input = e.target as HTMLInputElement;
  const files = Array.from(input.files || []);
  input.value = "";
  addPanelCommentFiles(files);
};
const onPanelCommentDrop = (files: File[]) => addPanelCommentFiles(files);
const removePanelCommentFile = (i: number) => {
  panelCommentFiles.value.splice(i, 1);
};
const onPanelCommentPaste = (event: ClipboardEvent) => {
  const items = event.clipboardData?.items;
  if (!items) return;
  const images: File[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    if (it.kind === "file" && it.type.startsWith("image/")) {
      const f = it.getAsFile();
      if (!f) continue;
      const ext = (f.type.split("/")[1] || "png").split(";")[0] || "png";
      const hasUsefulName =
        f.name && f.name !== "image.png" && !/^image\.\w+$/i.test(f.name);
      const named = hasUsefulName
        ? f
        : new File([f], `pasted-${Date.now()}-${i}.${ext}`, { type: f.type });
      images.push(named);
    }
  }
  if (!images.length) return;
  event.preventDefault();
  if (images.some((f) => f.size > 3145728)) {
    dialog.alert({ message: t("views.issueListView.alerts.attachLimit3MB") });
    return;
  }
  if (panelCommentFiles.value.length + images.length > 10) {
    dialog.alert({ message: t("views.issueListView.alerts.attachMaxCount") });
    return;
  }
  panelCommentFiles.value.push(...images);
};
const autoResizePanelCommentTextarea = () => {
  const el = panelCommentTextarea.value;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 200) + "px";
};
const onPanelCommentTextareaInput = () => {
  onPanelMentionInput();
  autoResizePanelCommentTextarea();
};
watch(panelCommentText, () => nextTick(autoResizePanelCommentTextarea));
const removePanelCommentAttachment = async (c: any, attachmentId: string) => {
  if (!selectedIssue.value) return;
  if (!(await dialog.confirm({ message: t("views.issueListView.alerts.attachmentDeleteConfirm"), danger: true }))) return;
  const next = ((c.attachments || []) as any[]).filter(
    (a) => a.id !== attachmentId
  );
  try {
    await issueStore.updateComment(
      selectedIssue.value.id,
      c.id,
      c.content || "",
      next
    );
    delete commentThumbs.value[attachmentId];
  } catch (e) {
    console.error("Failed to remove attachment:", e);
  }
};
const openCommentAttachment = async (commentId: string, att: any) => {
  if (!selectedIssue.value) return;
  try {
    const url = await issueStore.getCommentAttachmentUrl(
      selectedIssue.value.id,
      commentId,
      att.id
    );
    lightboxSrc.value = url;
    lightboxName.value = att.fileName || "";
    lightboxType.value = att.contentType || "";
  } catch {
    /* ignore */
  }
};
const isImageAttachment = (att: any) =>
  att?.contentType && String(att.contentType).startsWith("image/");
const commentThumbs = ref<Record<string, string>>({});
const loadCommentThumbs = async () => {
  if (!selectedIssue.value) return;
  for (const c of selectedIssue.value.comments || []) {
    for (const att of (c as any).attachments || []) {
      if (isImageAttachment(att) && !commentThumbs.value[att.id]) {
        try {
          commentThumbs.value[att.id] =
            await issueStore.getCommentAttachmentUrl(
              selectedIssue.value.id,
              c.id,
              att.id
            );
        } catch {
          /* ignore */
        }
      }
    }
  }
};
watch(
  () => selectedIssue.value?.id,
  () => {
    commentThumbs.value = {};
    loadCommentThumbs();
  },
  { immediate: true }
);
watch(() => selectedIssue.value?.comments?.length, loadCommentThumbs);

// ── panel mention autocomplete ──
const panelMentionOpen = ref(false);
const panelMentionQuery = ref("");
const panelMentionIdx = ref(0);
const panelMentionStart = ref(0);

const panelMentionPool = computed(() => {
  const pid = selectedIssue.value?.projectId;
  return pid
    ? issueStore.getAssigneesForProject(pid)
    : issueStore.assignees.filter((a) => a.active !== false);
});
const panelMentionFiltered = computed(() => {
  const q = panelMentionQuery.value.toLowerCase();
  return panelMentionPool.value
    .filter(
      (a) => a.name.toLowerCase().includes(q) || a.id.toLowerCase().includes(q)
    )
    .slice(0, 8);
});

const onPanelMentionInput = () => {
  const el = panelCommentTextarea.value;
  if (!el) return;
  const pos = el.selectionStart;
  const text = panelCommentText.value.slice(0, pos);
  const match = text.match(/@([^\s]*)$/);
  if (match) {
    panelMentionOpen.value = true;
    panelMentionQuery.value = match[1]!;
    panelMentionStart.value = pos - match[0].length;
    panelMentionIdx.value = 0;
  } else {
    panelMentionOpen.value = false;
  }
};

const selectPanelMention = (assignee: { name: string }) => {
  const before = panelCommentText.value.slice(0, panelMentionStart.value);
  const after = panelCommentText.value.slice(
    panelCommentTextarea.value?.selectionStart ?? panelMentionStart.value
  );
  panelCommentText.value = `${before}@${assignee.name} ${after}`;
  panelMentionOpen.value = false;
  nextTick(() => {
    const cursor = panelMentionStart.value + assignee.name.length + 2;
    panelCommentTextarea.value?.setSelectionRange(cursor, cursor);
    panelCommentTextarea.value?.focus();
    autoResizePanelCommentTextarea();
  });
};

const onPanelCommentKeydown = (e: KeyboardEvent) => {
  if (
    e.key === "Enter" &&
    (e.ctrlKey || e.metaKey) &&
    !panelMentionOpen.value
  ) {
    e.preventDefault();
    if (panelCommentText.value.trim()) submitPanelComment();
    return;
  }
  if (!panelMentionOpen.value) return;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    panelMentionIdx.value = Math.min(
      panelMentionIdx.value + 1,
      panelMentionFiltered.value.length - 1
    );
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    panelMentionIdx.value = Math.max(panelMentionIdx.value - 1, 0);
  } else if (e.key === "Enter" && panelMentionFiltered.value.length) {
    e.preventDefault();
    selectPanelMention(panelMentionFiltered.value[panelMentionIdx.value]!);
  } else if (e.key === "Escape") {
    e.stopPropagation();
    panelMentionOpen.value = false;
  }
};

const panelSortedComments = computed(() => {
  if (!selectedIssue.value) return [];
  return [...(selectedIssue.value.comments || [])].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt)
  );
});
const submitPanelComment = async () => {
  if (
    !selectedIssue.value ||
    (!panelCommentText.value.trim() && !panelCommentFiles.value.length) ||
    panelCommentSubmitting.value
  )
    return;
  const issueId = selectedIssue.value.id;
  await busy.run("panelComment", async () => {
    const sent = await issueStore.addComment(
      issueId,
      panelCommentText.value.trim(),
      panelCommentFiles.value
    );
    if (!sent) return false;
    panelCommentText.value = "";
    panelCommentFiles.value = [];
    // mergeIssues may have replaced the store issue object, so rebind selectedIssue to the latest reference
    const fresh = issueStore.issues.find((i) => i.id === issueId);
    if (fresh) selectedIssue.value = fresh;
    nextTick(autoResizePanelCommentTextarea);
    return true;
  }).catch((e) => console.error("Failed to add comment:", e));
};
const renderMention = (text: string) => {
  const names = new Set(issueStore.assignees.map((a) => a.name));
  // 1) markdown → HTML, handled exactly as in the modal's comments. breaks:true preserves a single
  //    newline as <br>.
  let html: string;
  try {
    html = marked.parse(joinSplitTableRows(text || ""), { async: false, gfm: true, breaks: true }) as string;
  } catch {
    html = (text || "").replace(/\n/g, "<br>");
  }
  // 2) Give the external links marked produced a new tab and a class.
  html = html.replace(
    /<a\s+href="(https?:\/\/[^"]+)"/g,
    '<a class="cmt-link" target="_blank" rel="noopener" href="$1"'
  );
  // 3) Replace @username mentions, matching only after '>' or whitespace to avoid matching inside
  //    HTML attributes.
  html = html.replace(/(^|[\s>])@([^\s<@]+)/g, (m, prefix, name) => {
    if (names.has(name))
      return `${prefix}<span class="mention-tag" data-mention="${name}">${name}</span>`;
    return m;
  });
  // 4) marked emits raw HTML verbatim, so a comment body is attacker-controlled markup until this
  //    point. Sanitize after the mention substitution, since that step inserts trusted markup of
  //    its own. (The detail modal already did this via highlightMentions; the panel did not.)
  return sanitizeHtml(html);
};

const onMentionClick = (e: MouseEvent) => {
  const target = e.target as HTMLElement;
  const name = target.dataset?.mention;
  if (name) openUserProfile(name);
};

const formatRelative = (ts: string) => {
  const diff = Math.floor((Date.now() - new Date(ts).getTime()) / 1000);
  if (diff < 60) return t("time.justNow");
  if (diff < 3600) return t("time.minutesAgo", { n: Math.floor(diff / 60) });
  if (diff < 86400) return t("time.hoursAgo", { n: Math.floor(diff / 3600) });
  if (diff < 604800) return t("time.daysAgo", { n: Math.floor(diff / 86400) });
  return formatDate(ts, { year: "numeric", month: "short", day: "numeric" });
};

const isPanelMyComment = (userId: string) =>
  authStore.currentUser?.userId === userId;
const panelEditingCommentId = ref<string | null>(null);
const panelEditingCommentText = ref("");
const panelEditingCommentAttachments = ref<any[]>([]);
const panelEditCommentTextarea = ref<HTMLTextAreaElement | null>(null);
const autoResizePanelEditTextarea = () => {
  const el = panelEditCommentTextarea.value;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 240) + "px";
};
const removePanelEditingAttachment = (attachmentId: string) => {
  panelEditingCommentAttachments.value =
    panelEditingCommentAttachments.value.filter((a) => a.id !== attachmentId);
};
const startPanelEditComment = (c: any) => {
  panelEditingCommentId.value = c.id;
  panelEditingCommentText.value = c.content;
  panelEditingCommentAttachments.value = [...((c.attachments || []) as any[])];
  nextTick(autoResizePanelEditTextarea);
};
const cancelPanelEditComment = () => {
  panelEditingCommentId.value = null;
  panelEditingCommentText.value = "";
  panelEditingCommentAttachments.value = [];
};
const panelEditCommentSaving = ref(false);
const savePanelEditComment = async (commentId: string) => {
  if (!selectedIssue.value) return;
  if (
    !panelEditingCommentText.value.trim() &&
    !panelEditingCommentAttachments.value.length
  )
    return;
  if (panelEditCommentSaving.value) return;
  panelEditCommentSaving.value = true;
  try {
    await issueStore.updateComment(
      selectedIssue.value.id,
      commentId,
      panelEditingCommentText.value.trim(),
      panelEditingCommentAttachments.value
    );
    panelEditingCommentId.value = null;
    panelEditingCommentText.value = "";
    panelEditingCommentAttachments.value = [];
  } catch (e) {
    console.error("Failed to update comment:", e);
  } finally {
    panelEditCommentSaving.value = false;
  }
};
const panelRemoveCommentBusy = ref<string | null>(null);
const removePanelComment = async (commentId: string) => {
  if (!selectedIssue.value) return;
  if (panelRemoveCommentBusy.value) return;
  if (!(await dialog.confirm({ message: t("views.issueListView.alerts.commentDeleteConfirm"), danger: true }))) return;
  panelRemoveCommentBusy.value = commentId;
  try {
    await issueStore.deleteComment(selectedIssue.value.id, commentId);
  } catch (e) {
    console.error("Failed to delete comment:", e);
  } finally {
    panelRemoveCommentBusy.value = null;
  }
};

const getPlannedReleases = (projectId: string) =>
  issueStore.teamReleases.filter(
    (r) => r.status === "planned" && r.projectId === projectId
  );
const setRelease = (issueId: string, releaseId: string) => {
  issueStore.updateIssue(issueId, { releaseId } as any);
};

const filteredIssues = computed(() => {
  let list = issueStore.sortedIssues.filter((i) => {
    // sub-issues are hidden from the main list by default, but when showSubInline is enabled they are included
    // and grouped in parent-child order by the post-processing step below.
    if (i.parentId && !showSubInline.value) return false;
    if (activeProject.value && i.projectId !== activeProject.value)
      return false;
    if (
      keyword.value &&
      !i.title.toLowerCase().includes(keyword.value.toLowerCase()) &&
      !i.code.toLowerCase().includes(keyword.value.toLowerCase())
    )
      return false;
    if (filterAssignee.value.length) {
      const wantUnassigned = filterAssignee.value.includes("__none__");
      const hasAssignee = !!i.assigneeId;
      const idMatch =
        hasAssignee && filterAssignee.value.includes(i.assigneeId);
      if (!((wantUnassigned && !hasAssignee) || idMatch)) return false;
    }
    if (filterType.value.length && !filterType.value.includes(i.type))
      return false;
    if (
      filterPriority.value.length &&
      !filterPriority.value.includes(i.priority)
    )
      return false;
    if (statusVisible.value[i.status] === false) return false;
    if (
      filterTag.value.length &&
      !(i.tags || []).some((t) => filterTag.value.includes(t))
    )
      return false;
    if (filterRelease.value === "__none__" && i.releaseId) return false;
    if (
      filterRelease.value &&
      filterRelease.value !== "__none__" &&
      i.releaseId !== filterRelease.value
    )
      return false;
    if (
      filterStatusCategory.value.length &&
      !filterStatusCategory.value.includes(getStatusCategory(i.status) || "")
    )
      return false;
    if (filterIssueResolution.value.length) {
      const r = i.resolution || "";
      const matched = r
        ? filterIssueResolution.value.includes(r)
        : filterIssueResolution.value.includes("__none__");
      if (!matched) return false;
    }
    return true;
  });

  if (sortKey.value) {
    const key = sortKey.value as keyof Issue;
    const dir = sortDir.value === "asc" ? 1 : -1;
    list = [...list].sort((a, b) => {
      let va = a[key] ?? "",
        vb = b[key] ?? "";
      if (key === "assigneeId") {
        va = issueStore.getAssigneeName(a.assigneeId);
        vb = issueStore.getAssigneeName(b.assigneeId);
      }
      if (key === "parentId") {
        va = getSubIssueCount(a.id) as any;
        vb = getSubIssueCount(b.id) as any;
        return ((va as number) - (vb as number)) * dir;
      }
      if (key === "releaseId") {
        va = issueStore.getReleaseById(a.releaseId)?.code || "";
        vb = issueStore.getReleaseById(b.releaseId)?.code || "";
      }
      if (key === "priority") {
        const pi: Record<string, number> = {
          urgent: 0,
          critical: 1,
          high: 2,
          medium: 3,
          low: 4,
        };
        return ((pi[a.priority] ?? 9) - (pi[b.priority] ?? 9)) * dir;
      }
      if (key === "code")
        return naturalCompare(va as string, vb as string) * dir;
      if (key === "updatedAt") {
        const cmp = (va as string).localeCompare(vb as string) * dir;
        return cmp !== 0
          ? cmp
          : (b.createdAt || "").localeCompare(a.createdAt || "");
      }
      if (typeof va === "string") return va.localeCompare(vb as string) * dir;
      return ((va as number) - (vb as number)) * dir;
    });
  }

  // sub-issue inline mode: re-group into parent-child order after sorting.
  // children sharing the same parent retain their relative sort order and are inserted immediately after their parent.
  if (showSubInline.value) {
    const subsByParent = new Map<string, typeof list>();
    const tops: typeof list = [];
    for (const i of list) {
      if (i.parentId) {
        const arr = subsByParent.get(i.parentId) || [];
        arr.push(i);
        subsByParent.set(i.parentId, arr);
      } else {
        tops.push(i);
      }
    }
    const reordered: typeof list = [];
    const seen = new Set<string>();
    for (const top of tops) {
      reordered.push(top);
      seen.add(top.id);
      const subs = subsByParent.get(top.id);
      if (subs) {
        for (const s of subs) {
          reordered.push(s);
          seen.add(s.id);
        }
      }
    }
    // if a child's parent was filtered out (orphan), append it at the end as-is.
    for (const i of list) {
      if (!seen.has(i.id)) reordered.push(i);
    }
    list = reordered;
  }

  return list;
});

// tab count: based on dashboardStats, aggregates todo+in-progress categories only (excludes done/blocker)
const countOpen = (m: Record<string, number>) => {
  let s = 0;
  for (const [k, n] of Object.entries(m)) {
    const c = getStatusCategory(k);
    if (c === "todo" || c === "doing") s += (n as number) || 0;
  }
  return s;
};
const filteredCountAll = computed(() => {
  const by = issueStore.dashboardStats?.byProjectStatus || {};
  const visible = new Set(issueStore.userProjects.map((p) => p.id));
  let sum = 0;
  for (const pid of Object.keys(by)) {
    if (!visible.has(pid)) continue;
    sum += countOpen((by as any)[pid] || {});
  }
  return sum;
});
const filteredCountByProject = (projectId: string) =>
  countOpen(issueStore.dashboardStats?.byProjectStatus?.[projectId] ?? {});
const projectTabCounts = computed<Record<string, number>>(() => {
  const out: Record<string, number> = { "": filteredCountAll.value };
  for (const p of issueStore.userProjects)
    out[p.id] = filteredCountByProject(p.id);
  return out;
});

watch(
  [
    keyword,
    filterAssignee,
    filterType,
    filterPriority,
    filterTag,
    filterRelease,
    filterStatusCategory,
    filterIssueResolution,
    statusVisible,
    perPage,
    activeProject,
  ],
  () => {
    page.value = 1;
  },
  { deep: true }
);
const displayTotal = computed(() => {
  if (useServerPaging.value)
    return serverPaged.value ? serverPaged.value.total : 0;
  return filteredIssues.value.length;
});
const totalPages = computed(() => {
  if (useServerPaging.value)
    return serverPaged.value ? Math.max(1, serverPaged.value.totalPages) : 1;
  return Math.max(1, Math.ceil(filteredIssues.value.length / perPage.value));
});
watch(totalPages, (tp) => {
  if (page.value > tp) page.value = tp;
});
// on page change — smoothly scroll the list back to the top once new data finishes loading
let pendingScrollTop = false;
const scrollListTop = () => {
  const el = (panelRef.value as HTMLElement | null)?.querySelector('.panel-scroll') as HTMLElement | null;
  el?.scrollTo({ top: 0, behavior: 'smooth' });
};
watch(page, () => {
  pendingScrollTop = true;
  if (!issuesLoading.value) {
    pendingScrollTop = false;
    nextTick(scrollListTop);
  }
});
watch(issuesLoading, (l) => {
  if (!l && pendingScrollTop) {
    pendingScrollTop = false;
    nextTick(scrollListTop);
  }
});
const pagedIssues = computed(() => {
  if (useServerPaging.value)
    return serverPaged.value ? serverPaged.value.items : [];
  return filteredIssues.value.slice(
    (page.value - 1) * perPage.value,
    page.value * perPage.value
  );
});

// The rendered list keeps the server's page (pagedIssues) flat, as before, and only splices the
// sub-issues in as an indented tree directly beneath an expanded parent.
// Sub-issues already present flat on the page — via the global toggle or a search — are not
// inserted twice.
const displayList = computed<Issue[]>(() => {
  const items = pagedIssues.value;
  // Header sub-issue mode: the server's sorted flat list stands, listing sub-issues alongside parents.
  if (showSubInline.value) return items;
  // Per-parent expansion mode: splice a parent's sub-issues in as a tree directly beneath it.
  const present = new Set(items.map((i) => i.id));
  const out: Issue[] = [];
  const seen = new Set<string>();
  const push = (i: Issue) => {
    if (seen.has(i.id)) return;
    seen.add(i.id);
    out.push(i);
  };
  for (const i of items) {
    push(i);
    if (expandedParents.value.has(i.id)) {
      for (const s of issueStore.getSubIssues(i.id)) {
        if (!present.has(s.id)) push(s); // leave sub-issues already on the page alone, avoiding duplicates
      }
    }
  }
  return out;
});

// Local dev stage column, the same reading 배포관리 shows — scanned from the mapped git checkout
// on the execution target, not the server. Opt-in via the toolbar toggle because every scan reads
// refs out of each mapped repo. CRM tickets have no branches, so the column never shows there.
const canReadGit = computed(() => agentCan("git"));
const showDevStage = ref(localStorage.getItem("il-show-dev-stage") === "1");
watch(showDevStage, (v) => {
  localStorage.setItem("il-show-dev-stage", v ? "1" : "0");
});
const devColOn = computed(() => canReadGit.value && showDevStage.value && !isCrmProject.value);
const devStages = reactive<Record<string, IssueStage>>({});
const devScanning = ref(false);
/** Guards against a stale scan clearing the flag a newer one just set. */
let devScanSeq = 0;
const devCodes = computed(() => (devColOn.value ? [...new Set(displayList.value.map((i) => i.code).filter(Boolean))] : []));
watch(
  () => devCodes.value.join(","),
  async () => {
    const codes = devCodes.value;
    if (!codes.length) return;
    const seq = ++devScanSeq;
    devScanning.value = true;
    try {
      for (const s of await scanIssueStages(codes)) devStages[s.code] = s;
    } catch { /* no mapping / not a git checkout — cells stay blank */ }
    finally { if (seq === devScanSeq) devScanning.value = false; }
  },
  { immediate: true }
);
// git can lag the issue (history not fetched, a repo layout it cannot read). A finished issue
// showing "working" is wrong, so that reading is dropped rather than shown (IST-84).
// IST-115-4. A chip click goes to the conversation the issue already has; with none, to the same
// work window the side panel's agent button opens. AgentActions decides which, so the chip and the
// side panel's buttons cannot disagree.
const canOpenWork = computed(() => !readOnly.value && agentCan("session"));
const workIssue = ref<Issue | null>(null);
const workActions = ref<InstanceType<typeof AgentActions> | null>(null);
/** Without an agent to run, the chip stays a label and the click falls through to the row. */
function onDevChip(e: Event, issue: Issue) {
  if (!canOpenWork.value) return;
  e.stopPropagation();
  void openWork(issue);
}
async function openWork(issue: Issue) {
  workIssue.value = issue;
  await nextTick();
  await workActions.value?.openExisting();
}

const devStageKey = (code: string, status?: string): string => {
  const stage = devStages[code]?.stage || "";
  if (stage === "working" && status && getStatusCategory(status) === "done") return "";
  return stage;
};
const devTooltip = (code: string): string => {
  const entry = devStages[code];
  if (!entry) return "";
  if (!entry.repos.length) return t("agent.devStatus.noBranches");
  return entry.repos
    .map((r) => `${r.name}: ${t("agent.devStatus.stage." + r.stage)}${r.mergedDevelop ? " (develop ✓)" : ""}`)
    .join("\n");
};

// IDs of the sub-issues spliced in by a badge click, used for the indentation and icon.
// Sub-issues surfaced flat by the global toggle or a search stay ordinary rows, so they are excluded.
const subRowIds = computed<Set<string>>(() => {
  if (showSubInline.value) return new Set(); // header mode lists them flat, so no indentation or icon
  const present = new Set(pagedIssues.value.map((i) => i.id));
  const s = new Set<string>();
  for (const p of pagedIssues.value) {
    if (!expandedParents.value.has(p.id)) continue;
    for (const sub of issueStore.getSubIssues(p.id)) {
      if (!present.has(sub.id)) s.add(sub.id);
    }
  }
  return s;
});
const pageNumbers = computed((): (number | string)[] => {
  const tp = totalPages.value,
    cp = page.value;
  if (tp <= 7) return Array.from({ length: tp }, (_, i) => i + 1);
  const r: (number | string)[] = [1];
  if (cp > 3) r.push("...");
  for (let i = Math.max(2, cp - 1); i <= Math.min(tp - 1, cp + 1); i++)
    r.push(i);
  if (cp < tp - 2) r.push("...");
  r.push(tp);
  return r;
});

const dueClass = (issue: Issue) => {
  if (issue.status === "done") return "";
  const d = Math.ceil((new Date(issue.endDate).getTime() - Date.now()) / 864e5);
  return d < 0 ? "overdue" : d <= 2 ? "soon" : "";
};
const assigneeIdsOf = (issue: Issue): string[] =>
  issue.assigneeIds && issue.assigneeIds.length
    ? issue.assigneeIds
    : issue.assigneeId
    ? [issue.assigneeId]
    : [];
const goToProfile = (id: string) => {
  if (readOnly.value) return; // public mode blocks navigation to a profile page (user profile links are inert)
  if (!id) return;
  router.push({ name: "profile", params: { id } });
};
const assignSelfToSelected = async () => {
  const me = issueStore.currentAssignee;
  if (!me || !selectedIssue.value) return;
  try {
    await issueStore.updateIssue(
      selectedIssue.value.id,
      { assigneeIds: [me.id], assigneeId: me.id } as any,
      selectedIssue.value.projectId
    );
  } catch (e) {
    console.error(e);
  }
};
const addSelfToSelected = async () => {
  const me = issueStore.currentAssignee;
  if (!me || !selectedIssue.value) return;
  const ids = assigneeIdsOf(selectedIssue.value);
  if (ids.includes(me.id)) return;
  const next = [...ids, me.id];
  try {
    await issueStore.updateIssue(
      selectedIssue.value.id,
      { assigneeIds: next, assigneeId: next[0] } as any,
      selectedIssue.value.projectId
    );
  } catch (e) {
    console.error(e);
  }
};

const isPanelWatching = computed(() => {
  const me = issueStore.currentAssignee;
  if (!me || !selectedIssue.value) return false;
  return toIdList((selectedIssue.value as any).watcherIds).includes(me.id);
});
const addSelfPanelWatcher = async () => {
  const me = issueStore.currentAssignee;
  if (!me || !selectedIssue.value) return;
  const ids = toIdList((selectedIssue.value as any).watcherIds);
  if (ids.includes(me.id)) return;
  try {
    await issueStore.updateIssue(
      selectedIssue.value.id,
      { watcherIds: [...ids, me.id] } as any,
      selectedIssue.value.projectId,
      { optimistic: true, silent: true } as any
    );
  } catch (e) {
    console.error(e);
  }
};
const removeSelfPanelWatcher = async () => {
  const me = issueStore.currentAssignee;
  if (!me || !selectedIssue.value) return;
  const ids = toIdList((selectedIssue.value as any).watcherIds);
  const next = ids.filter((x: string) => x !== me.id);
  try {
    await issueStore.updateIssue(
      selectedIssue.value.id,
      { watcherIds: next } as any,
      selectedIssue.value.projectId,
      { optimistic: true, silent: true } as any
    );
  } catch (e) {
    console.error(e);
  }
};

// whether at least one filter value is active — used to highlight the reset button
const hasActiveFilters = computed(() => {
  if (keyword.value) return true;
  if (filterType.value.length) return true;
  if (filterPriority.value.length) return true;
  if (filterAssignee.value.length) return true;
  if (filterTag.value.length) return true;
  if (filterRelease.value) return true;
  if (filterStatusCategory.value.length) return true;
  if (filterStatus.value.length) return true;
  if (filterIssueResolution.value.length) return true;
  if (filterReporter.value.length) return true;
  if (filterAccount.value.length || filterChannel.value.length || filterReception.value.length) return true;
  if (filterServiceType.value || filterResolution.value || filterCategoryMajor.value) return true;
  if (filterMisjudged.value) return true;
  if (filterUnassigned.value) return true;
  if (filterOverdue.value) return true;
  if (filterDue.value) return true;
  if (filterCreatedThisWeek.value) return true;
  if (filterCreatedAfter.value || filterCreatedBefore.value) return true;
  if (filterUpdatedAfter.value || filterUpdatedBefore.value) return true;
  if (filterStartAfter.value || filterStartBefore.value) return true;
  if (filterEndAfter.value || filterEndBefore.value) return true;
  if (Object.values(statusVisible.value).some((v) => v === false)) return true;
  return false;
});

const resetFilters = () => {
  keyword.value = "";
  filterType.value = [];
  filterPriority.value = [];
  filterAssignee.value = [];
  filterTag.value = [];
  filterRelease.value = "";
  filterStatusCategory.value = [];
  filterStatus.value = [];
  filterIssueResolution.value = [];
  filterReporter.value = [];
  filterAccount.value = [];
  filterChannel.value = [];
  filterReception.value = [];
  filterServiceType.value = "";
  filterResolution.value = "";
  filterCategoryMajor.value = "";
  filterMisjudged.value = false;
  filterUnassigned.value = false;
  filterOverdue.value = false;
  filterDue.value = false;
  filterCreatedThisWeek.value = false;
  filterCreatedAfter.value = "";
  filterCreatedBefore.value = "";
  filterUpdatedAfter.value = "";
  filterUpdatedBefore.value = "";
  filterStartAfter.value = "";
  filterStartBefore.value = "";
  filterEndAfter.value = "";
  filterEndBefore.value = "";
  sortKey.value = "updatedAt";
  sortDir.value = "desc";
  for (const k of Object.keys(statusVisible.value))
    statusVisible.value[k] = true;
};
</script>

<style scoped lang="scss">
.page-layout {
  display: flex;
  height: 100%;
  min-height: 0;
  gap: 0;
}

.panel-resizer {
  width: 16px;
  flex-shrink: 0;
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

.main-area {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  gap: var(--space-3);
}

/* ── Detail Panel ── */
.detail-panel {
  width: 380px;
  flex-shrink: 0;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-sm);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: slideIn 0.2s var(--ease-default);
  /* Width is user-resizable, so the header reflows on the panel's width, not the viewport's. */
  container: dp-panel / inline-size;
}
@keyframes slideIn {
  from {
    opacity: 0;
    transform: translateX(16px);
  }
  to {
    opacity: 1;
    transform: translateX(0);
  }
}

/* Wide: code/type · agent · conversation | refresh·link·edit·delete·expand·close on one row.
   Narrow (see @container dp-panel): code/type | agent·conversation·expand·close, then the rest
   on a right-aligned second row. */
.dp-header {
  display: flex;
  align-items: center;
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--neutral-50);
  flex-shrink: 0;
  gap: var(--space-2);
}
.dp-header-left {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  min-width: 0;
  min-height: 30px;
  grid-area: left;
}
.dp-header-actions {
  flex-wrap: wrap;
  margin-left: auto;
  justify-content: flex-end;
}
.dp-code {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-500);
  font-weight: 500;
}
.dp-code-copy {
  cursor: pointer;
  transition: color 0.1s;
  position: relative;

  &:hover {
    color: var(--primary-500);
  }
}
.copy-tip {
  position: absolute;
  top: 100%;
  left: 50%;
  transform: translate(-50%, 4px);
  background: var(--neutral-900);
  color: var(--neutral-0);
  font-size: var(--text-xxs);
  font-family: var(--font-sans);
  font-weight: 500;
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  white-space: nowrap;
  pointer-events: none;
  z-index: 100;
  animation: copy-tip-fade 0.2s ease-out;
}
@keyframes copy-tip-fade {
  from {
    opacity: 0;
    transform: translate(-50%, 0);
  }
  to {
    opacity: 1;
    transform: translate(-50%, 4px);
  }
}
.dp-code-input {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-500);
  font-weight: 500;
  border: 1px dashed transparent;
  border-radius: var(--radius-sm);
  padding: 2px 6px;
  background: none;
  outline: none;
  width: 80px;
  transition: all 0.15s;

  &:hover {
    border-color: var(--neutral-300);
  }

  &:focus {
    border-color: var(--primary-400);
    border-style: solid;
    background: var(--neutral-0);
    box-shadow: 0 0 0 2px var(--primary-50);
    color: var(--neutral-800);
  }
}

.dp-header-actions {
  grid-area: actions;
  order: 2;
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.dp-header-end {
  grid-area: end;
  display: contents;
  > * { order: 3; }
}
/* Auto margins on both sides of the agent group (the actions carry margin-left: auto) split the
   free space evenly, so it sits centred between the code and the right-hand buttons. */
.dp-agent { order: 1; margin-left: auto; }
/* Square icon-only toolbar buttons, the same 28px box as the refresh button. */
.dp-icon-btn { width: 28px; padding: 0; }
.dp-view-only { display: inline-flex; align-items: center; justify-content: center; height: 28px; color: var(--neutral-400); cursor: help; }
@container dp-panel (max-width: 510px) {
  .dp-header {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      "left end"
      "actions actions";
  }
  .dp-header-end {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-height: 30px;
  }
}
.dp-btn-danger {
  color: var(--danger-base);
  border-color: color-mix(in srgb, var(--danger-base) 50%, transparent);

  &:hover {
    background: var(--danger-light);
    color: var(--danger-dark);
    border-color: var(--danger-base);
  }
}

.dp-btn-primary {
  color: var(--primary-600);
  border-color: var(--primary-100);
  background: var(--primary-50);

  &:hover {
    background: var(--primary-100);
    color: var(--primary-700);
    border-color: var(--primary-300);
  }
}
.dp-link svg {
  flex-shrink: 0;
}
.dp-close {
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: none;
  font-size: var(--text-lg);
  color: var(--neutral-400);
  border-radius: var(--radius-md);
  transition: all 0.1s;

  &:hover {
    background: var(--neutral-50);
    color: var(--neutral-800);
  }
}

.dp-body {
  flex: 1;
  overflow-y: auto;
  /* Same top padding as the modal's .modal-body: the sticky .ic-header's top offset
     (-space-4) cancels it, so the title still pins flush once scrolled. */
  padding: var(--space-4) var(--space-4) var(--space-4);
}
.dp-title {
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: 700;
  color: var(--neutral-950);
  margin: 0 0 var(--space-3) 0;
  padding: 0;
  line-height: 1.3;
}

.dp-props {
  display: flex;
  flex-direction: column;
  gap: 0;
}
.dp-row {
  display: flex;
  align-items: center;
  padding: 6px 0;
  min-height: 36px;
  gap: var(--space-2);
}
.dp-label {
  width: 80px;
  font-size: var(--text-xs);
  color: var(--neutral-500);
  flex-shrink: 0;
  font-weight: 500;
}

.dp-proj {
  font-size: var(--text-xs);
  font-weight: 600;
  padding: 3px 10px;
  border-radius: var(--radius-full);
  border: 1px solid;
}
.dp-assignee {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 2px 8px;
  font-size: var(--text-sm);
  color: var(--neutral-800);
  flex-wrap: wrap;
}
.dp-member-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: var(--radius-md);
  transition: background 0.1s;

  &:hover {
    background: var(--neutral-50);

    .dp-member-name {
      color: var(--primary-600);
      text-decoration: underline;
    }
  }
}
.dp-member-name {
  font-size: var(--text-sm);
  color: var(--neutral-800);
}
.member-clickable {
  cursor: pointer;
}
.assignee-name,
.reporter-name {
  &.member-clickable:hover {
    color: var(--primary-600);
    text-decoration: underline;
  }
}

.avatar-stack-item.member-clickable:hover {
  filter: brightness(0.9);
}

/* Dim the name of a withdrawn (inactive) member */
.name-withdrawn {
  opacity: 0.55;
  font-style: italic;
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
.dp-avatar {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--text-xxs);
  font-weight: 600;
  color: #fff;
}
.dp-value-text {
  font-size: var(--text-sm);
  color: var(--neutral-800);
  padding: 2px 8px;
}
.dp-mono {
  font-size: var(--text-sm);
  color: var(--neutral-800);
  padding: 2px 8px;
}

.dp-tags {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.dp-tag {
  font-size: var(--text-xxs);
  padding: 1px 7px;
  border-radius: var(--radius-full);
  background: var(--neutral-50);
  color: var(--neutral-600);
  border: 1px solid var(--neutral-100);
}
.dp-tag-clickable {
  cursor: pointer;
  transition: all 0.1s;

  &:hover {
    background: var(--primary-50);
    color: var(--primary-600);
    border-color: var(--primary-200);
  }
}

.dp-divider {
  height: 1px;
  background: var(--neutral-100);
  margin: var(--space-3) 0;
}
.desc-toolbar {
  display: flex;
  gap: 4px;
  margin-bottom: var(--space-2);
}
.desc-toggle {
  padding: 3px 10px;
  font-size: var(--text-xs);
  font-weight: 500;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-sm);
  background: var(--neutral-0);
  color: var(--neutral-500);
  cursor: pointer;
  transition: all 0.1s;
  font: inherit;

  &:hover {
    background: var(--neutral-50);
    color: var(--neutral-700);
  }

  &.active {
    background: var(--primary-50);
    color: var(--primary-600);
    border-color: var(--primary-200);
  }
}
.dp-desc {
  font-size: var(--text-sm);
  color: var(--neutral-700);
  line-height: 1.7;
  word-break: break-word;

  :deep(.jira-table) {
    border-collapse: collapse;
    margin: var(--space-2) 0;
    font-size: var(--text-sm);

    th,
    td {
      border: 1px solid var(--neutral-200);
      padding: 4px 8px;
      text-align: left;
    }

    th {
      background: var(--neutral-50);
      font-weight: 600;
    }
  }

  :deep(p) {
    margin: 0 0 var(--space-2) 0;
  }

  :deep(ul),
  :deep(ol) {
    padding-left: var(--space-5);
    margin: 0 0 var(--space-2) 0;
  }

  :deep(blockquote) {
    border-left: 3px solid var(--neutral-200);
    padding-left: var(--space-3);
    color: var(--neutral-500);
  }

  :deep(code) {
    background: var(--neutral-50);
    padding: 1px 4px;
    border-radius: 3px;
    font-family: var(--font-mono);
    font-size: var(--text-xs);
  }

  :deep(pre) {
    background: var(--neutral-50);
    padding: var(--space-3);
    border-radius: var(--radius-md);
    overflow-x: auto;
  }

  :deep(a) {
    color: var(--primary-500);
    text-decoration: underline;

    &:hover {
      color: var(--primary-600);
    }
  }

  :deep(img) {
    max-width: 100%;
    height: auto;
    border-radius: var(--radius-md);
    margin: var(--space-2) 0;
    cursor: zoom-in;
    transition: opacity 0.15s;

    &:hover {
      opacity: 0.85;
    }
  }
}

/* ── Panel Comments ── */
.dp-comments {
  margin-top: var(--space-4);
  border-top: 1px solid var(--neutral-100);
  padding-top: var(--space-3);
}
.dp-comments-header {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-800);
  margin-bottom: var(--space-2);
  display: flex;
  align-items: center;
  gap: var(--space-1);
}
.dp-comments-count {
  font-size: var(--text-xxs);
  font-weight: 500;
  color: var(--neutral-500);
  background: var(--neutral-50);
  padding: 1px 6px;
  border-radius: var(--radius-full);
}
.dp-comment-input-wrap {
  display: flex;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
}
.dp-comment-avatar {
  width: 24px;
  height: 24px;
  border-radius: var(--radius-full);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--text-xxs);
  font-weight: 600;
  color: #fff;
  flex-shrink: 0;
}
.dp-comment-textarea {
  width: 100%;
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  font-size: var(--text-xs);
  font-family: var(--font-body);
  color: var(--neutral-800);
  resize: vertical;
  min-height: 40px;
  line-height: 1.5;
  transition: border-color 0.15s;

  &:focus {
    outline: none;
    border-color: var(--primary-400);
    box-shadow: 0 0 0 2px var(--primary-50);
  }

  &::placeholder {
    color: var(--neutral-400);
  }
}
.dp-comment-submit {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  align-self: flex-end;
  padding: 4px 12px;
  font-size: var(--text-xs);
  font-weight: 500;
  background: var(--primary-500);
  color: #fff;
  border: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background 0.15s;

  &:hover:not(:disabled) {
    background: var(--primary-600);
  }
  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
}
.dp-comment-item {
  display: flex;
  gap: var(--space-2);
  padding: var(--space-2) 0;

  & + & {
    border-top: 1px solid var(--neutral-50);
  }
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
.dp-comment-content {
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


  // Block elements produced by marked (paragraphs, lists, code, quotes, headings) — the same rules
  // as the modal's comments (.comment-content).
  :deep(p),
  :deep(ul),
  :deep(ol),
  :deep(blockquote),
  :deep(pre),
  :deep(h1),
  :deep(h2),
  :deep(h3),
  :deep(h4),
  :deep(h5),
  :deep(h6) {
    margin: 0;
  }
  :deep(* + p),
  :deep(* + ul),
  :deep(* + ol),
  :deep(* + blockquote),
  :deep(* + pre),
  :deep(* + h1),
  :deep(* + h2),
  :deep(* + h3),
  :deep(* + h4),
  :deep(* + h5),
  :deep(* + h6) {
    margin-top: 6px;
  }
  :deep(ul),
  :deep(ol) {
    padding-left: var(--space-5);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  :deep(li) {
    margin: 0;
    line-height: 1.6;
  }
  :deep(li > p) {
    margin: 0;
    line-height: 1.6;
  }
  :deep(li > p + p) {
    margin-top: 4px;
  }
  :deep(li > ul),
  :deep(li > ol) {
    margin-top: 0;
  }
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
  :deep(a:hover) {
    color: var(--primary-600);
  }
}
.dp-comment-content {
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

    &:hover {
      background: var(--primary-100);
    }
  }
}

.dp-comment-actions {
  margin-left: auto;
  display: flex;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.15s;
}

.dp-comment-item:hover .dp-comment-actions {
  opacity: 1;
}
.dp-comment-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 5px;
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
.dp-comment-edit-area {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.dp-comment-edit-btns {
  display: flex;
  gap: var(--space-1);
  justify-content: flex-end;
}
.dp-comment-cancel {
  padding: 4px 12px;
  font-size: var(--text-xs);
  font-weight: 500;
  background: none;
  color: var(--neutral-500);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: all 0.15s;

  &:hover {
    background: var(--neutral-50);
  }
}

.dp-comment-user-link {
  cursor: pointer;
  color: var(--primary-500);
  transition: color 0.1s;

  &:hover {
    color: var(--primary-600);
    text-decoration: underline;
  }
}
/* ── panel parent issue ── */
.dp-pi-wrap {
  padding: 0 var(--space-4);
  margin-top: var(--space-2);
  padding-top: var(--space-2);
  border-top: 1px solid var(--neutral-100);
}
.dp-pi-header {
  margin-bottom: var(--space-1);
}
.dp-pi-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-500);
}
.dp-pi-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 4px 0;
  cursor: pointer;
  font-size: var(--text-xs);
  border-radius: var(--radius-sm);

  &:hover {
    background: var(--neutral-25);
  }
}
.dp-pi-code {
  font-family: var(--font-mono);
  font-size: var(--text-xxs);
  color: var(--neutral-500);
  flex-shrink: 0;
}
.dp-pi-title {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--neutral-800);
}

/* ── panel comment input fixed at bottom ── */
.dp-comment-input-fixed {
  display: flex;
  align-items: flex-end;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-top: 1px solid var(--neutral-100);
  background: var(--neutral-0);
  flex-shrink: 0;
}
.dp-mention-wrap {
  position: relative;
}

/* ── Tab Bar ── */
.tab-bar {
  display: flex;
  align-items: center;
  gap: 0;
  flex-shrink: 0;
  padding: 0 var(--space-4);
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xs);
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
}
.tab-flex {
  flex: 1;
}
.tab-bar {
  &::-webkit-scrollbar {
    display: none;
  }
}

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
  cursor: pointer;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  transition: all 0.15s;
  font: inherit;
  white-space: nowrap;
  flex-shrink: 0;

  &:hover {
    color: var(--neutral-800);
  }

  &.active {
    color: var(--primary-600);
    border-bottom-color: var(--primary-500);

    .tab-count {
      background: var(--primary-50);
      color: var(--primary-600);
    }
  }
}

.tab-dot {
  width: 10px;
  height: 10px;
  border-radius: var(--radius-sm);
  flex-shrink: 0;
}

.tab-count {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  background: var(--neutral-100);
  padding: 0 6px;
  border-radius: var(--radius-full);
  color: var(--neutral-500);
}

/* ── Panel ── */
.toolbar {
  flex-shrink: 0;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xs);
  padding: var(--space-3) var(--space-5);
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  justify-content: flex-end;
}
.toolbar-row-1 {
  display: contents;
}
.cat-chip-row {
  display: inline-flex;
  gap: var(--space-3);
  margin-left: auto;
  align-items: center;
}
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
  transition: color 0.1s;

  .cat-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    border: 1.5px solid currentColor;
    box-sizing: border-box;
    transition: background 0.1s;
  }

  .cat-icon {
    width: 13px;
    height: 13px;
  }

  &:hover {
    color: var(--neutral-700);
  }

  &.active .cat-dot {
    background: currentColor;
  }

  &.cat-todo.active {
    color: var(--neutral-700);
    font-weight: 600;
  }
  &.cat-doing.active {
    color: var(--primary-600);
    font-weight: 600;
  }
  &.cat-done.active {
    color: var(--success-dark);
    font-weight: 600;
  }
  &.cat-dev.active {
    color: var(--primary-600);
    font-weight: 600;
  }
  &.cat-due.active {
    color: var(--danger-500, #e53e3e);
    font-weight: 600;
  }
}
/* The shared .panel (main.scss) plus only the list-specific deltas. */
.panel {
  flex: 1;
  /* Size container for the footer's @container rule at the end of this sheet. It has to sit on an
     ancestor — an element cannot query a container it declares itself — and this is the box whose
     width actually changes when the side panel opens, which is the case the viewport misses. */
  container-type: inline-size;
}
.panel-title {
  font-family: var(--font-display);
  font-size: var(--text-md);
  font-weight: 600;
  color: var(--neutral-900);
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-right: auto;
  flex-shrink: 0;
}
.count {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: 600;
  background: var(--neutral-100);
  color: var(--neutral-500);
  padding: 1px 7px;
  border-radius: var(--radius-full);
}
.field {
  padding: 0 8px;
  height: 32px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  font-size: var(--text-xs);
  color: var(--neutral-800);
  outline: none;
  font: inherit;
  &:focus {
    border-color: var(--primary-400);
    box-shadow: 0 0 0 3px var(--primary-50);
  }
  &-tag {
    max-width: 90px;
  }
}
.filter-group {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.toolbar {
  &:not(.toolbar-wrapped) .filter-group {
    justify-content: flex-end;
  }

  &.toolbar-wrapped {
    .filter-group {
      width: 100%;
    }
    .desktop-create-btn {
      margin-left: auto;
    }
  }
}
.field-type {
  max-width: 72px;
}
.field-search {
  width: 170px;
}
.search-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.search-wrap {
  .field-search {
    padding-right: 28px;
    width: 170px;
  }
}

/* Summary copy: link button + level dropdown, opening upward since it sits in the footer */
.il-summary-dd {
  position: relative;
}

.il-summary-list {
  position: absolute;
  right: 0;
  bottom: calc(100% + 4px);
  z-index: 30;
  min-width: 170px;
  padding: 4px;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
}

.il-summary-item {
  display: block;
  width: 100%;
  padding: 6px 8px;
  text-align: left;
  white-space: nowrap;
  font-size: var(--text-xs);
  color: var(--neutral-700);
  background: none;
  border: none;
  border-radius: var(--radius-sm);
  cursor: pointer;

  &:hover { background: var(--neutral-50); color: var(--primary-600); }
}

/* ISS-23: Excel download button, using the same outline style as btn-reset */
.il-export-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  padding: 0 10px;
  /* The footer's action column is a 1fr share, so without this the label breaks mid-word before
     the container query ever gets a chance to drop it. */
  white-space: nowrap;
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

.btn-reset {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  padding: 0 10px;
  font-size: var(--text-xs);
  color: var(--neutral-600);
  background: var(--neutral-0);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  cursor: pointer;
  font: inherit;
  font-size: var(--text-xs);

  &:hover {
    color: var(--primary-600);
    border-color: var(--primary-300);
    background: var(--primary-50);
  }

  // show inverted when at least one filter is active
  &.active {
    color: var(--on-primary, white);
    background: var(--primary-600);
    border-color: var(--primary-600);

    &:hover {
      color: var(--on-primary, white);
      background: var(--primary-700);
      border-color: var(--primary-700);
    }
  }
}
.filter-assignee-wrap {
  display: inline-flex;
  align-items: center;
}
.filter-assignee-wrap :deep(.as-wrap) {
  width: 100px;
}
.filter-assignee-wrap :deep(.as-btn) {
  width: 100%;
  height: 32px;
  padding: 0 22px 0 8px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  font-size: var(--text-xs);
  color: var(--neutral-800);
  position: relative;
  overflow: hidden;
}
.filter-assignee-wrap :deep(.as-btn):hover {
  border-color: var(--neutral-300);
  color: var(--neutral-800);
}
.filter-assignee-wrap :deep(.as-name) {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.filter-assignee-wrap :deep(.as-chev) {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
}

/* ── Active Tag Bar ── */
.active-tag-bar {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
}
.active-tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-xs);
  font-weight: 500;
  padding: 3px 10px;
  border-radius: var(--radius-full);
  background: var(--primary-50);
  color: var(--primary-600);
  border: 1px solid var(--primary-200);
  cursor: pointer;
  transition: all 0.1s;

  &:hover {
    background: var(--primary-100);
  }
  svg {
    opacity: 0.6;
  }
}
.status-toggles {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  flex-wrap: wrap;
}
.status-toggle {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 8px;
  height: 32px;
  border-radius: var(--radius-full);
  cursor: pointer;
  transition: all 0.15s;
  user-select: none;

  &:hover {
    background: var(--neutral-50);
  }
  &.off {
    opacity: 0.4;
  }
}
.st-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  transition: background 0.15s;
}
.st-label {
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--neutral-700);
}
/* .btn and .btn-primary come from the global stylesheet (main.scss) */

/* CRM list: text of the swapped cells (channel / intake type / account) */
.il-crm-cell {
  font-size: var(--text-sm);
  color: var(--neutral-700);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.il-crm-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 6px;
  vertical-align: middle;
  flex-shrink: 0;
}
.il-crm-filter-opt { display: inline-flex; align-items: center; }

/* ── Grid columns (shared by header and rows) ── */
.grid-cols {
  display: grid;
  align-items: center;
  justify-items: center;
  text-align: center;
  padding: 0 var(--space-2);
  column-gap: var(--space-3);
  grid-template-columns: 70px minmax(400px, 1fr) 52px 64px 76px 90px 60px 72px 72px 72px 72px 96px 24px;
}
.grid-cols.has-project {
  grid-template-columns: 70px 72px minmax(380px, 1fr) 52px 64px 76px 90px 60px 72px 72px 72px 72px 96px 24px;
}
/* CRM: the release column (96px) is dropped, leaving one column fewer.
   The channel, intake-type and account cells hold text labels rather than the narrow icon width a
   regular issue uses, so they are widened to keep the headers (CHANNEL / RECEPTION TYPE / ACCOUNT)
   from overlapping. */
.grid-cols.is-crm {
  grid-template-columns: 70px minmax(360px, 1fr) 96px 116px 84px 90px 100px 72px 72px 72px 72px 24px;
}
.grid-cols.is-crm.has-project {
  grid-template-columns: 70px 72px minmax(340px, 1fr) 96px 116px 84px 90px 100px 72px 72px 72px 72px 24px;
}
/* Resolution (해결상태) column, inserted after status. Only on non-CRM projects and only when the
   org has options configured, so a table that does not use the field keeps its previous width. */
.grid-cols.has-resolution {
  grid-template-columns: 70px minmax(340px, 1fr) 52px 64px 76px 84px 90px 60px 72px 72px 72px 72px 96px 24px;
}
.grid-cols.has-resolution.has-project {
  grid-template-columns: 70px 72px minmax(320px, 1fr) 52px 64px 76px 84px 90px 60px 72px 72px 72px 72px 96px 24px;
}
/* Local dev stage (작업상황) column, after status/resolution. Toolbar toggle; never on CRM. */
.grid-cols.has-dev {
  grid-template-columns: 70px minmax(320px, 1fr) 52px 64px 76px 84px 90px 60px 72px 72px 72px 72px 96px 24px;
}
.grid-cols.has-dev.has-project {
  grid-template-columns: 70px 72px minmax(300px, 1fr) 52px 64px 76px 84px 90px 60px 72px 72px 72px 72px 96px 24px;
}
.grid-cols.has-dev.has-resolution {
  grid-template-columns: 70px minmax(280px, 1fr) 52px 64px 76px 84px 84px 90px 60px 72px 72px 72px 72px 96px 24px;
}
.grid-cols.has-dev.has-resolution.has-project {
  grid-template-columns: 70px 72px minmax(260px, 1fr) 52px 64px 76px 84px 84px 90px 60px 72px 72px 72px 72px 96px 24px;
}
/* Same chip as the DEV column in 배포관리. */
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
  &.dev-chip-open {
    cursor: pointer;
    &:hover, &:focus-visible { box-shadow: 0 0 0 1px currentColor; outline: none; }
  }
}

.il-res-empty {
  font-size: var(--text-sm);
  color: var(--neutral-300);
}
.prio-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.prio-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 14px;
}
.prio-dash {
  font-weight: 700;
  line-height: 1;
}

/* ── Table Head ── */
.sortable {
  cursor: pointer;
  user-select: none;
  transition: color 0.1s;
  white-space: nowrap;

  &:hover {
    color: var(--neutral-700);
  }
}
.sort-arrow {
  display: inline-flex;
  align-items: center;
  margin-left: 2px;
  color: var(--primary-500);
}
.sort-arrow-svg {
  transition: transform 0.12s ease;

  &.is-desc {
    transform: rotate(180deg);
  }
}
.list-head {
  padding-top: 8px;
  padding-bottom: 8px;
  position: sticky;
  top: 0;
  z-index: 10;
  min-width: min-content;
  border: none;
  border-bottom: 1px solid var(--neutral-100);
}

// "show sub-issues inline" toggle button inside the title column header.
.il-toggle-sub {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  vertical-align: middle;
  margin-left: 6px;
  padding: 2px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--neutral-400);
  cursor: pointer;
  line-height: 0;
  transition: background .1s, color .1s, border-color .1s;

  &:hover {
    color: var(--neutral-700);
    background: var(--neutral-50);
    border-color: var(--neutral-200);
  }

  &.active {
    color: var(--primary-600);
    background: var(--primary-50);
    border-color: var(--primary-200);
  }

  svg { display: block; }
}

/* ── Column helpers ── */
.c-title {
  min-width: 0;
  overflow: hidden;
  text-align: left;
  justify-self: stretch;
}
.project-badge {
  display: inline-block;
  font-size: var(--text-xs);
  font-weight: 600;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  white-space: nowrap;
}
.c-assignee {
  display: flex;
  align-items: center;
  gap: 6px;
  justify-self: center;
}
/* ISS-19: inline assignee edit caret, revealed on cell hover */
.assignee-edit-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px;
  border: none;
  background: transparent;
  color: var(--neutral-400);
  border-radius: var(--radius-sm);
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.1s, color 0.1s, background 0.1s;

  &:hover { color: var(--primary-500); background: var(--neutral-100); }
}
.c-assignee:hover .assignee-edit-btn { opacity: 1; }
.c-reporter {
  justify-self: center;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
}
.reporter-ava { flex-shrink: 0; }
.reporter-name {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.c-date {
  text-align: center;
}
/* Shared date column header — keeps the label (which sorts) and the date-filter icon on one line,
   truncating the label so it cannot overflow the column and intrude on the next header */
.c-date-filterable {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-width: 0;
  max-width: 100%;

  .sortable {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
}
/* ── assignee autocomplete ── */
.assignee-autocomplete {
  position: relative;
}
.assignee-autocomplete {
  .field {
    width: 90px;
    padding-right: 20px;
  }
}
.assignee-clear {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 16px;
  height: 16px;
  border: none;
  background: var(--neutral-200);
  color: var(--neutral-500);
  border-radius: 50%;
  font-size: var(--text-xs);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
}
.assignee-clear {
  &:hover {
    background: var(--neutral-300);
  }
}
.assignee-dropdown {
  position: absolute;
  top: 100%;
  left: 0;
  margin-top: 4px;
  min-width: 160px;
  max-height: 200px;
  overflow-y: auto;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-xl);
  padding: 3px;
  z-index: 100;
}
.assignee-drop-item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 6px 10px;
  font-size: var(--text-xs);
  color: var(--neutral-700);
  border: none;
  background: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  text-align: left;
  font: inherit;
}
.assignee-drop-item {
  &:hover,
  &.highlight {
    background: var(--neutral-50);
  }

  &.selected {
    background: var(--primary-50);
    color: var(--primary-600);
    font-weight: 600;
  }
}
.assignee-drop-avatar {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--text-xxs);
  font-weight: 600;
  color: #fff;
  flex-shrink: 0;
}

/* ── column filter ── */
.col-release {
  display: flex;
  align-items: center;
  gap: 2px;
  position: relative;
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
  transition: all 0.1s;
}
.col-filter-btn {
  &:hover,
  &.active {
    color: var(--primary-500);
    background: var(--primary-50);
  }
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
  text-align: left;
}
.col-filter-item {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  padding: 4px 8px;
  font-size: var(--text-xs);
  font-family: var(--font-mono);
  color: var(--neutral-700);
  border: none;
  background: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  text-align: left;

  &:hover {
    background: var(--neutral-50);
  }

  &.selected {
    padding-left: 22px;
    background: transparent;
    color: var(--neutral-800);
    font-weight: 500;

    &::before {
      content: "✓";
      position: absolute;
      left: 6px;
      top: 50%;
      transform: translateY(-50%);
      color: var(--primary-500);
      font-weight: 700;
      font-size: var(--text-xs);
    }
  }

  &.active {
    background: var(--primary-50);
    color: var(--primary-700);
  }

  &.cat-todo:not(.selected) {
    color: var(--neutral-700);
  }
  &.cat-doing:not(.selected) {
    color: var(--primary-600);
  }
  &.cat-done:not(.selected) {
    color: var(--success-dark);
  }
}

.col-filter-item-row {
  gap: 6px;
  font-family: var(--font-body);
}

.col-filter-avatar {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  font-size: var(--text-xxs);
  font-weight: 700;
  flex-shrink: 0;
  border: 1px solid #fff;
  box-sizing: border-box;
}
.col-filter-search-wrap {
  position: sticky;
  top: 0;
  background: var(--neutral-0);
  z-index: 1;
  margin-bottom: 4px;
  position: relative;
}
.col-filter-search-wrap .col-filter-search {
  position: static;
  width: 100%;
  padding-right: 22px;
}
.col-filter-search-clear {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 16px;
  height: 16px;
  border: none;
  background: var(--neutral-300);
  color: #fff;
  border-radius: 50%;
  font-size: var(--text-xs);
  line-height: 1;
  padding: 0;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.col-filter-search-clear {
  &:hover {
    background: var(--neutral-500);
  }
}

.col-filter-search {
  width: 100%;
  padding: 4px 8px;
  font-size: var(--text-xs);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-sm);
  outline: none;
  background: var(--neutral-0);
  margin-bottom: 0;
  box-sizing: border-box;

  &:focus {
    border-color: var(--primary-400);
    box-shadow: 0 0 0 2px var(--primary-50);
  }
}

.release-select {
  padding: 2px 4px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: none;
  font: inherit;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-600);
  cursor: pointer;
  outline: none;
  width: 96px;
  max-width: 100%;

  &:hover {
    border-color: var(--neutral-200);
    background: var(--neutral-25);
  }

  &:focus {
    border-color: var(--primary-400);
    box-shadow: 0 0 0 2px var(--primary-50);
  }
}

/* ── Scroll ── */
.panel-scroll {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
}

/* ── Row ── */
.row {
  padding-top: var(--space-2);
  padding-bottom: var(--space-2);
  border-bottom: 1px solid var(--neutral-50);
  cursor: pointer;
  transition: background 0.1s;
}
/* let the v-for wrapper div take the natural width of the grid row — enables horizontal scroll on narrow screens */
.issue-row-wrap {
  min-width: min-content;
}
.sk-row {
  min-height: 38px;
  cursor: default;
}
.sk-cell {
  width: 100%;
  display: flex;
  justify-content: center;
  align-items: center;
}
.sk-title {
  justify-content: flex-start;
}
.row {
  &:last-child {
    border-bottom: none;
  }
  &:hover {
    background: var(--neutral-25);
  }
}

.code-text {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-500);
}
.code-link {
  cursor: pointer;
  transition: color 0.1s;

  &:hover {
    color: var(--primary-500);
    text-decoration: underline;
  }
}
.title-text {
  font-size: var(--text-sm);
  color: var(--neutral-900);
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.comment-badge {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-family: var(--font-mono);
  font-size: var(--text-xxs);
  color: var(--neutral-500);
  flex-shrink: 0;
  margin-left: 4px;
}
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
  /* reset the button defaults */
  background: none;
  border: none;
  padding: 1px 4px;
  border-radius: var(--radius-sm);
  transition: all 0.1s;
}
.sub-inline-badge:hover {
  color: var(--primary-500);
  background: var(--primary-50);
}
.sub-inline-badge.expanded {
  color: var(--primary-500);
  background: var(--primary-50);
}
/* Sub-issue row: indented title with a leading icon */
.sub-row-icon {
  flex-shrink: 0;
  color: var(--neutral-400);
  margin-right: 4px;
}
.is-sub-row .c-title {
  padding-left: 22px;
}
.is-sub-row .title-text {
  color: var(--neutral-600);
}
.is-sub-row .mobile-row-top {
  padding-left: 16px;
}
.c-title {
  display: flex;
  align-items: center;
  min-width: 0;
}

/* ── Pill (status/priority) ── */
.pill {
  /* Tone/shared properties defined in the global .pill in main.scss. Overrides only here. */
  border: none;
  &:hover { filter: brightness(0.95); }
}

.pill-sm {
  cursor: default;
}

/* ── Status Dropdown ── */
/* ── Status Dropdown (teleport fixed) ── */
.dd-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 10px;
  font-size: var(--text-sm);
  color: var(--neutral-700);
  border: none;
  background: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  text-align: left;
  font: inherit;
}
.dd-item {
  &:hover {
    background: var(--neutral-50);
  }
  &.sel {
    font-weight: 600;
    color: var(--neutral-900);
  }
}

/* ── Assignee ── */
.avatar {
  width: 18px;
  height: 18px;
  font-size: var(--text-xxs);
  font-weight: 600;
}
.avatar-stack {
  display: inline-flex;
  align-items: center;
}
.avatar-stack {
  .avatar {
    border: 2px solid var(--neutral-600);
    box-sizing: content-box;
  }
}

.avatar {
  &.avatar-more {
    background: var(--neutral-300);
    color: var(--neutral-700);
  }
  &.avatar-unassigned {
    background: var(--neutral-100);
    color: var(--neutral-600);
  }
}
:global([data-theme="dark"]) {
  .avatar-stack .avatar {
    border: 2px solid var(--neutral-0);
  }
  .avatar.avatar-unassigned {
    background: var(--neutral-200);
    color: var(--neutral-50);
  }
}
.assignee-name {
  font-size: var(--text-sm);
  color: var(--neutral-700);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ── Date ── */
.date-mono {
  font-size: var(--text-xs);
  color: var(--neutral-500);
}
.date-mono {
  &.overdue {
    color: var(--danger-base);
    font-weight: 600;
  }
  &.soon {
    color: var(--warning-dark);
    font-weight: 500;
  }
}

/* ── Progress ── */

/* ── Delete ── */
.btn-del {
  width: 26px;
  height: 26px;
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-md);
  background: none;
  color: var(--neutral-400);
  border: none;
  opacity: 0;
  cursor: pointer;
  transition: all 0.1s;
}
.btn-del {
  &:hover {
    background: var(--neutral-100);
    color: var(--danger-base);
  }
}

.row:hover .btn-del {
  opacity: 1;
}

/* ── Pagination ── */
.panel-foot {
  flex-shrink: 0;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-5);
  border-top: 1px solid var(--neutral-100);
  background: var(--neutral-25);
}
.foot-left {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  justify-self: start;
  min-width: 0;
}
.foot-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  justify-content: flex-end;
  justify-self: end;
}
.foot-info {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  font-family: var(--font-mono);
  /* "1–6 / 6" is one unit; letting it break puts the range and the total on separate lines. */
  white-space: nowrap;
}
.foot-right {
  display: flex;
  align-items: center;
  gap: var(--space-4);
}
.field-xs {
  padding: 2px 6px;
  font-size: var(--text-xs);
  width: 56px;
}
.pager {
  display: flex;
  gap: 2px;
  justify-self: center;
}
.pg {
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: none;
  border-radius: var(--radius-md);
  color: var(--neutral-600);
  font-size: var(--text-xs);
  font-family: var(--font-mono);
  cursor: pointer;
}
.pg {
  &:hover:not(:disabled) {
    background: var(--neutral-100);
  }
  &:disabled {
    opacity: 0.3;
    cursor: default;
  }
  &.active {
    background: var(--primary-500);
    color: #fff;
    font-weight: 600;
  }
}
.pg-dots {
  width: 24px;
  text-align: center;
  color: var(--neutral-500);
  font-size: var(--text-xs);
  line-height: 28px;
}

/* ── Empty ── */
.empty {
  text-align: center;
  padding: var(--space-16) var(--space-8);
  color: var(--neutral-500);
  strong {
    display: block;
    font-size: var(--text-md);
    color: var(--neutral-600);
    margin-bottom: var(--space-1);
  }
}

/* ── Mobile Row (hidden on desktop) ── */
.mobile-row {
  display: none;
}

/* ── Responsive ── */
@media (max-width: 1100px) {
  .detail-panel {
    width: 320px;
  }
}
@media (max-width: 768px) {
  .page-layout {
    flex-direction: column;
  }
  .detail-panel {
    display: none;
  }
  .toolbar {
    /* A wrapping row, not a column — the chip row below sizes itself along the main axis, and in a
       column that basis is height, which collapsed the chips to nothing. */
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
  }
  .toolbar {
    padding: var(--space-2) var(--space-3);
    justify-content: flex-start;
  }
  /* Two rows, as in 문서관리: title + chips on the first, filters + 새 이슈 on the second. The chip
     row scrolls sideways instead of wrapping, and the filter row stays on one line. */
  .toolbar-row-1 {
    display: contents;
  }
  .panel-title {
    flex: 0 0 auto;
  }
  .cat-chip-row {
    flex: 1 1 0;
    min-width: 0;
    justify-content: flex-end;
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
    &::-webkit-scrollbar {
      display: none;
    }
    .cat-chip {
      flex-shrink: 0;
    }
  }
  .status-toggles {
    width: 100%;
    order: 3;
    flex-wrap: nowrap;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
    &::-webkit-scrollbar {
      display: none;
    }
    .status-toggle {
      height: auto;
      padding: 3px 8px;
      flex-shrink: 0;
    }
  }
  .filter-group {
    width: 100%;
    justify-content: flex-start;
    flex-wrap: nowrap;
  }
  .search-wrap {
    flex: 1 1 35%;
    min-width: 0;

    .field-search {
      width: 100%;
      min-width: 0;
    }
  }
  .filter-group :deep(.ac-wrap) {
    flex: 0 1 28%;
    min-width: 0;
  }
  .btn-reset,
  .desktop-create-btn {
    flex: 0 0 auto;
  }
  .tab-bar {
    overflow-x: auto;
    padding: 0 var(--space-3);
  }
  .panel-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
  }
  /* Count (left) and Excel (right) sit on one line; the pager goes on the line below, centered —
     this keeps them from stacking vertically */
  .foot-left { justify-content: flex-start; }
  .foot-actions { justify-content: flex-end; }
  .pager {
    order: 3;
    flex: 1 1 100%;
    flex-wrap: wrap;
    justify-content: center;
  }

  /* hide desktop grid, show mobile card */
  .list-head {
    display: none;
  }
  .desktop-row {
    display: none !important;
  }
  .mobile-row {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: var(--space-2) var(--space-4);
    border-bottom: 1px solid var(--neutral-50);
    cursor: pointer;
    &:hover {
      background: var(--neutral-25);
    }
  }
  .mobile-row-top {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;

    .title-text {
      font-size: var(--text-base);
      font-weight: 500;
      flex: 1;
      min-width: 0;
      white-space: pre-wrap;
      overflow: hidden;
      text-overflow: ellipsis;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
    }
  }
  .mobile-row-bottom {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-wrap: wrap;
    .date-mono {
      margin-left: auto;
    }
  }
  .mobile-assignee {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: var(--text-xs);
    color: var(--neutral-600);
  }
  .mobile-status {
    flex-shrink: 0;
  }
  .mobile-sub-badge {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-family: var(--font-mono);
    font-size: var(--text-xxs);
    color: var(--primary-500);
    flex-shrink: 0;
    /* reset the button defaults */
    background: none;
    border: none;
    padding: 1px 4px;
    border-radius: var(--radius-sm);
    cursor: pointer;
  }
  .mobile-sub-badge.expanded {
    background: var(--primary-50);
  }
  .sk-mobile-row {
    display: flex;
    cursor: default;
  }
}

.filter-user-info {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.filter-user-id {
  font-family: var(--font-mono);
  font-size: var(--text-xxs);
  color: var(--neutral-500);
  white-space: nowrap;
}
.per-page-select {
  font-family: var(--font-mono);
}
/* The footer degrades in two steps rather than one, so it stays on a single line as long as it
   can. Measured against .panel (the list column), which is what the side panel actually narrows.
   Step 1 — drop the button labels; the icons and their titles carry the meaning. */
@container (max-width: 620px) {
  .foot-btn-label {
    display: none;
  }
  .il-export-btn {
    padding: 0 8px;
  }
}

/* Step 2 — even icon-only, the count, pager and buttons no longer fit abreast: count and buttons
   share the top line, the pager wraps below and centres, as the 768px breakpoint does. */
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
