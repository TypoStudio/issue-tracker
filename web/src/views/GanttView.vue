<template>
  <div class="gantt-wrap">
    <!-- Project Tabs -->
    <!-- Skip the header teleport for anonymous public access — avoids a crash from a missing Teleport target (a single public project needs no tabs) -->
    <Teleport v-if="!embed && !issueStore.readOnly && headerSlotReady" to=".header-project-slot">
      <ProjectPicker
        v-model="activeProject"
        :projects="issueStore.userProjects"
        all-option
        :all-label="t('views.gantt.tabAll')"
        :counts="projectTabCounts"
      />
    </Teleport>

    <!-- Toolbar -->
    <div class="toolbar">
      <div class="toolbar-left">
        <button class="nav-btn" @click="moveMonth(-1)">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('chevron-left')"></svg>
        </button>
        <strong class="month-label">{{ monthLabel }}</strong>
        <button class="nav-btn" @click="moveMonth(1)">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('chevron-right')"></svg>
        </button>
        <div v-if="!embed" class="view-toggle" role="group" :aria-label="t('views.gantt.viewMode')">
          <button type="button" :class="{ active: viewMode === 'timeline' }" :aria-pressed="viewMode === 'timeline'" @click="viewMode = 'timeline'">{{ t('views.gantt.modeTimeline') }}</button>
          <button type="button" :class="{ active: viewMode === 'calendar' }" :aria-pressed="viewMode === 'calendar'" @click="viewMode = 'calendar'">{{ t('views.gantt.modeCalendar') }}</button>
        </div>
        <button class="btn-today" @click="goToToday">
          <svg class="btn-today-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('calendar')"></svg>
          {{ t('views.gantt.today') }}
        </button>
        <span v-if="ganttLoading" class="gantt-loading-dot" :title="t('views.gantt.loading')" :aria-label="t('views.gantt.loading')"></span>
      </div>
      <div class="toolbar-right">
        <!-- status category chips (expanded form) -->
        <span class="cat-chip-row">
          <button v-for="cat in allStatusCategories" :key="cat" type="button" class="cat-chip" :class="['cat-' + categoryClass(cat), { active: isCatActive(cat) }]" @click="toggleCatChip(cat)">
            <svg v-if="['todo','doing','done'].includes(categoryClass(cat))" class="cat-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="categoryIcon(categoryClass(cat))"></svg>
            <span v-else class="cat-dot"></span>{{ catLabel(cat) }}
          </button>
        </span>

        <!-- assignee filter (shared component used in IssueListView too) -->
        <AssigneeFilter
          v-model="filterAssignee"
          v-model:open="assigneeFilterOpen"
          :options="assigneeFilterOptions"
          :title="t('views.gantt.assigneeFilterTitle')"
          align-end
        />
      </div>
    </div>

    <!-- Calendar mode (IST-65): the same issue list on the left, months scrolling vertically on the right -->
    <div v-if="viewMode === 'calendar'" class="gantt-container cal-layout">
      <div class="cal-list">
        <div class="cal-list-head section-title">
          <div class="header-info-top">
          <span>{{ t('views.gantt.issues') }}</span>
          <select v-model="sortMode" class="gantt-sort-select" :title="t('views.gantt.sortTitle')">
            <option value="createdAtDesc">{{ t('views.gantt.sort.createdDesc') }}</option>
            <option value="createdAtAsc">{{ t('views.gantt.sort.createdAsc') }}</option>
            <option value="startDateAsc">{{ t('views.gantt.sort.startAsc') }}</option>
            <option value="startDateDesc">{{ t('views.gantt.sort.startDesc') }}</option>
            <option value="endDateAsc">{{ t('views.gantt.sort.dueAsc') }}</option>
            <option value="endDateDesc">{{ t('views.gantt.sort.dueDesc') }}</option>
            <option value="priorityHigh">{{ t('views.gantt.sort.priorityHigh') }}</option>
            <option value="priorityLow">{{ t('views.gantt.sort.priorityLow') }}</option>
          </select>
          </div>
            <div class="header-info-show">
              <button type="button" class="show-chip" :class="{ active: groupByAssignee }" :aria-pressed="groupByAssignee" :title="t('views.gantt.groupByAssignee')" :aria-label="t('views.gantt.groupByAssignee')" @click.stop="groupByAssignee = !groupByAssignee">
                <svg class="show-chip-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('user')"></svg>
              </button>
              <button type="button" class="show-chip active" :title="t(`views.gantt.showMode.${showMode}`)" :aria-label="t(`views.gantt.showMode.${showMode}`)" @click="cycleShow">
                <svg class="show-chip-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="showMode === 'both' ? actionIcon('layers') : navIcon(showMode === 'releases' ? 'release' : 'issues')"></svg>
              </button>
              <button type="button" class="show-chip" :class="{ active: onlyDelayed }" :aria-pressed="onlyDelayed" :title="t('views.gantt.onlyDelayed')" :aria-label="t('views.gantt.onlyDelayed')" @click="onlyDelayed = !onlyDelayed">
                <svg class="show-chip-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('history')"></svg>
              </button>
              <button type="button" class="show-chip" :class="{ active: byCreated }" :aria-pressed="byCreated" :title="t('views.gantt.byCreated')" :aria-label="t('views.gantt.byCreated')" @click.stop="byCreated = !byCreated">
                <svg class="show-chip-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('clock')"></svg>
              </button>
            </div>
        </div>
        <div v-if="ganttLoading && visibleIssues.length === 0" class="p-4"><LoadingInline block :label="t('views.gantt.loading')" /></div>
        <div v-else-if="visibleIssues.length === 0" class="ui-empty empty-msg">{{ t('views.gantt.empty') }}</div>
        <template v-for="g in calendarGroups" :key="g.key">
          <div v-if="groupByAssignee" class="group-head" :class="{ collapsed: isGroupCollapsed(g.key) }" @click="toggleGroup(g.key)">
            <svg class="group-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-down')"></svg>
            <UserAvatar v-if="g.id" :id="g.id" :size="18" />
            <span class="group-head-name">{{ g.name }}</span>
            <span class="group-head-count">{{ g.issues.length }}</span>
          </div>
        <div
          v-for="issue in groupRows(g)"
          :key="issue.id"
          class="info-col info-col-clickable cal-list-row"
          :class="{ 'cal-list-row-active': calHighlightId === issue.id, 'is-hover': hoverId === issue.id }"
          :title="t('views.gantt.gotoTitle')"
          @click="focusOnCalendar(issue)"
          @mouseenter="setHover(issue.id, 'list')"
          @mouseleave="setHover(null)"
        >
          <div class="issue-top issue-clickable" @click.stop="openIssue(issue)">
            <span class="issue-code" :style="{ color: getCatColor(issue) }">{{ issue.code }}</span>
            <span v-for="b in badgesOf(issue)" :key="b" class="plugin-badge">{{ b }}</span><span v-if="issue.tags && issue.tags.length" class="title-tag-chip">{{ issue.tags[0] }}</span><span class="issue-title">{{ issue.title }}</span>
          </div>
          <div class="issue-meta">
            <UserAvatar :id="issue.assigneeId" :size="20" />
            <span class="assignee-link">{{ issueStore.getAssigneeName(issue.assigneeId) }}</span>
            <span class="meta-sep">·</span>
            <span class="meta-due">{{ t('views.gantt.dueLabel', { value: formatShortDate(issue.endDate) }) }}</span>
          </div>
        </div>
        </template>
      </div>
      <GanttCalendar
        ref="calRef"
        :issues="calendarIssues"
        :view-start="viewStart"
        :view-end="viewEnd"
        :holidays="holidayMap"
        :today="todayStr"
        :bar-color="(i) => getStatusColor(i.status)"
        :highlight-id="calHighlightId"
        :hover-id="hoverId"
        :dim-others="hoverFromList"
        :off-kind="offKind"
        :assignee-name="(i) => (i.assigneeId ? issueStore.getAssigneeName(i.assigneeId) : '')"
        :code-color="(i) => issueStore.getProjectById(i.projectId)?.color || ''"
        :delay-title="delayTitle"
        :draggable="canDrag"
        :can-drag="canEditIssue"
        :saving-id="savingId"
        :leaves="calLeaves"
        :releases="calReleases"
        :by-created="byCreated"
        @open="openIssue"
        @hover="(id) => setHover(id, 'bar')"
        @reschedule="commitDrag"
        @open-release="(id) => { const r = visibleReleases.find((x) => x.id === id); if (r) goToRelease(r) }"
        @extend-prev="extendRange(-1)"
        @extend-next="extendRange(1)"
        @visible-month="(y, m) => { currentYear = y; currentMonth = m }"
      />
    </div>

    <!-- Gantt Chart -->
    <div v-else class="gantt-container">
      <div class="gantt-body" :class="{ 'has-hover': hoverFromList }" ref="ganttBodyEl">
        <!-- Header (sticky) -->
        <div class="gantt-header">
          <div class="info-col header-info section-title">
            <div class="header-info-top">
              <span>{{ t('views.gantt.issues') }}</span>
              <select v-model="sortMode" class="gantt-sort-select" @click.stop :title="t('views.gantt.sortTitle')">
                <option value="createdAtDesc">{{ t('views.gantt.sort.createdDesc') }}</option>
                <option value="createdAtAsc">{{ t('views.gantt.sort.createdAsc') }}</option>
                <option value="startDateAsc">{{ t('views.gantt.sort.startAsc') }}</option>
                <option value="startDateDesc">{{ t('views.gantt.sort.startDesc') }}</option>
                <option value="endDateAsc">{{ t('views.gantt.sort.dueAsc') }}</option>
                <option value="endDateDesc">{{ t('views.gantt.sort.dueDesc') }}</option>
                <option value="priorityHigh">{{ t('views.gantt.sort.priorityHigh') }}</option>
                <option value="priorityLow">{{ t('views.gantt.sort.priorityLow') }}</option>
              </select>
            </div>
            <div class="header-info-show">
              <button type="button" class="show-chip" :class="{ active: groupByAssignee }" :aria-pressed="groupByAssignee" :title="t('views.gantt.groupByAssignee')" :aria-label="t('views.gantt.groupByAssignee')" @click.stop="groupByAssignee = !groupByAssignee">
                <svg class="show-chip-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('user')"></svg>
              </button>
              <button type="button" class="show-chip active" :title="t(`views.gantt.showMode.${showMode}`)" :aria-label="t(`views.gantt.showMode.${showMode}`)" @click="cycleShow">
                <svg class="show-chip-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="showMode === 'both' ? actionIcon('layers') : navIcon(showMode === 'releases' ? 'release' : 'issues')"></svg>
              </button>
              <button type="button" class="show-chip" :class="{ active: onlyDelayed }" :aria-pressed="onlyDelayed" :title="t('views.gantt.onlyDelayed')" :aria-label="t('views.gantt.onlyDelayed')" @click="onlyDelayed = !onlyDelayed">
                <svg class="show-chip-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('history')"></svg>
              </button>
              <button type="button" class="show-chip" :class="{ active: byCreated }" :aria-pressed="byCreated" :title="t('views.gantt.byCreated')" :aria-label="t('views.gantt.byCreated')" @click.stop="byCreated = !byCreated">
                <svg class="show-chip-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('clock')"></svg>
              </button>
            </div>
          </div>
          <div class="timeline-col">
            <!-- month label row (absolute position — pixel-aligned with day-cells) -->
            <div class="month-strip" :style="{ width: days.length * 24 + 'px' }">
              <div v-for="g in monthGroups" :key="`${g.year}-${g.month}`" class="month-strip-cell" :style="{ left: g.offset * 24 + 'px', width: g.days * 24 + 'px' }">{{ g.label }}</div>
            </div>
            <div class="day-headers">
              <div v-for="day in days" :key="day.date" class="day-cell" :class="{ today: day.isToday, weekend: day.isWeekend || !!day.holiday, 'month-start': day.isMonthStart }" :title="day.holiday || undefined">
                <span class="day-num">{{ day.day }}</span>
                <span class="day-name">{{ day.name }}</span>
              </div>
            </div>
          </div>
        </div>
        <!-- releases: collapsed into a single row by default, expandable into one row per release -->
        <div v-if="visibleReleases.length" class="gantt-row gantt-row-release gantt-row-release-head">
          <div class="info-col info-col-clickable" @click="toggleReleasesCollapsed()" :title="releasesCollapsed ? t('views.gantt.expandReleases') : t('views.gantt.collapseReleases')">
            <div class="issue-top">
              <span class="release-icon">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('release')"></svg>
              </span>
              <span class="issue-title">{{ t('views.gantt.releasesRow', { n: visibleReleases.length }) }}</span>
              <span class="rel-collapse-chev" :class="{ collapsed: releasesCollapsed }">
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('chevron-down')"></svg>
              </span>
            </div>
          </div>
          <div class="timeline-col">
            <div class="timeline-grid">
              <div v-for="day in days" :key="day.date" class="grid-line" :class="{ today: day.isToday, weekend: day.isWeekend || !!day.holiday, 'month-start': day.isMonthStart }"></div>
              <template v-if="releasesCollapsed">
                <div
                  v-for="b in collapsedReleaseBars" :key="'crel-' + b.release.id"
                  class="release-bar"
                  :class="{ 'release-bar-stacked': b.stacked }"
                  :style="{ ...b.style, background: issueStore.getProjectById(b.release.projectId)?.color || 'var(--primary-500)' }"
                  :title="`${releaseDisplayCode(b.release)} ${b.release.title} (${b.release.scheduledDate})`"
                  @click="goToRelease(b.release)"
                >
                  <span v-if="!b.stacked && locale === 'ko'" class="release-bar-label">{{ t('views.gantt.releaseBar') }}</span>
                </div>
              </template>
            </div>
          </div>
        </div>
        <div v-for="release in (releasesCollapsed ? [] : visibleReleases)" :key="'rel-' + release.id" class="gantt-row gantt-row-release">
          <div class="info-col info-col-clickable" @click="scrollToDate(release.scheduledDate, 'smooth')" :title="t('views.gantt.gotoTitle')">
            <div class="issue-top issue-clickable" @click.stop="goToRelease(release)">
              <span class="release-icon" :class="{ released: release.status === 'released' }">
                <svg :fill="release.status === 'released' ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('release')"></svg>
              </span>
              <span class="issue-code release-code-pill" :style="{ color: issueStore.getProjectById(release.projectId)?.color }">{{ releaseDisplayCode(release) }}</span>
              <span class="issue-title">{{ release.title }}</span>
            </div>
            <div class="issue-meta">
              <span class="meta-due">{{ t('views.gantt.expectedLabel', { value: formatShortDate(release.scheduledDate) }) }}</span>
              <span class="meta-sep">·</span>
              <span>{{ issueStore.getProjectName(release.projectId) }}</span>
            </div>
          </div>
          <div class="timeline-col">
            <div class="timeline-grid">
              <div v-for="day in days" :key="day.date" class="grid-line" :class="{ today: day.isToday, weekend: day.isWeekend || !!day.holiday, 'month-start': day.isMonthStart }"></div>
              <div
                v-if="getReleaseBarStyle(release.scheduledDate)"
                class="release-bar"
                :style="{ ...getReleaseBarStyle(release.scheduledDate)!, background: issueStore.getProjectById(release.projectId)?.color || 'var(--primary-500)' }"
                :title="`${releaseDisplayCode(release)} ${release.title} (${release.scheduledDate})`"
                @click="goToRelease(release)"
              >
                <span v-if="locale === 'ko'" class="release-bar-label">{{ t('views.gantt.releaseBar') }}</span>
              </div>
            </div>
          </div>
        </div>

        <template v-if="ganttLoading && visibleIssues.length === 0">
          <div v-for="i in 5" :key="`sk-g-${i}`" class="gantt-row sk-gantt-row">
            <div class="info-col" style="display:flex; flex-direction:column; gap:6px; padding:8px 10px;">
              <Skeleton width="60%" height="14" />
              <div style="display:flex; align-items:center; gap:8px;">
                <Skeleton width="20" height="20" shape="circle" />
                <Skeleton width="40%" height="12" />
              </div>
            </div>
            <div class="timeline-col" :style="{ width: (days.length * 24) + 'px', padding: '14px 10px', display: 'flex', alignItems: 'center' }">
              <Skeleton width="100%" height="18" />
            </div>
          </div>
        </template>
        <div v-else-if="visibleIssues.length === 0 && visibleReleases.length === 0" class="ui-empty empty-msg">{{ t('views.gantt.empty') }}</div>
        <template v-for="g in issueGroups" :key="g.key">
        <div v-if="groupByAssignee" class="gantt-row gantt-group-row">
          <div class="info-col">
            <div class="group-head" :class="{ collapsed: isGroupCollapsed(g.key) }" @click="toggleGroup(g.key)">
              <svg class="group-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-down')"></svg>
              <UserAvatar v-if="g.id" :id="g.id" :size="18" />
              <span class="group-head-name">{{ g.name }}</span>
              <span class="group-head-count">{{ g.issues.length }}</span>
            </div>
          </div>
          <div class="timeline-col" :style="{ width: days.length * 24 + 'px' }"></div>
        </div>
        <div v-for="issue in groupRows(g)" :key="issue.id" class="gantt-row" :class="{ 'is-hover': hoverId === issue.id }">
          <!-- left issue info -->
          <div class="info-col info-col-clickable" @click="scrollToDate(barDates(issue)?.startDate || issue.startDate, 'smooth')" :title="t('views.gantt.gotoTitle')" @mouseenter="setHover(issue.id, 'list')" @mouseleave="setHover(null)">
            <div class="issue-top issue-clickable" @click.stop="openIssue(issue)">
              <span class="issue-code" :style="{ color: getCatColor(issue) }">{{ issue.code }}</span>
              <span v-if="issue.tags && issue.tags.length" class="title-tag-chip">{{ issue.tags[0] }}</span><span class="issue-title">{{ issue.title }}</span>
            </div>
            <div class="issue-meta">
              <UserAvatar :id="issue.assigneeId" :size="20" />
              <span class="assignee-link" @click.stop="issueStore.readOnly || router.push({ name: 'profile', params: { id: issue.assigneeId } })">{{ issueStore.getAssigneeName(issue.assigneeId) }}</span>
              <span class="meta-sep">·</span>
              <span class="meta-due">{{ t('views.gantt.dueLabel', { value: formatShortDate(issue.endDate) }) }}</span>
            </div>
          </div>
          <!-- right timeline -->
          <div class="timeline-col">
            <div class="timeline-grid">
              <!-- grid lines -->
              <!-- the assignee's leave and extra work days (IST-65) are marked on their issue rows -->
              <div v-for="day in days" :key="day.date" class="grid-line" :class="[{ today: day.isToday, weekend: day.isWeekend || !!day.holiday, 'month-start': day.isMonthStart }, leaveClass(issue, day)]" :title="leaveTitle(issue, day)"></div>
              <!-- bars -->
              <div
                v-if="getBarStyle(issue)"
                class="bar"
                :class="{ 'bar-draggable': canDragIssue(issue), 'bar-dragging': drag?.id === issue.id, 'bar-saving': savingId === issue.id, 'bar-hover': hoverId === issue.id, 'bar-unassigned': !issue.assigneeId, 'bar-estimated': isEstimated(issue) }"
                :style="getBarStyle(issue)"
                :title="drag?.id === issue.id ? `${dragDates(issue).startDate} ~ ${dragDates(issue).endDate}` : `${issue.title} (${isEstimated(issue) ? t('views.gantt.byCreatedBar', { start: barDates(issue)!.startDate, end: barDates(issue)!.endDate }) : `${issue.startDate} ~ ${issue.endDate}`})`"
                @pointerdown="onBarPointerDown($event, issue)"
                @click="onBarClick(issue)"
                @mouseenter="setHover(issue.id, 'bar')"
                @mouseleave="setHover(null)"
              >
                <span v-for="h in barHatches(issue)" :key="h.date" class="bar-hatch" :class="`bar-hatch-${h.kind}`" :style="{ left: h.left + 'px' }" :title="h.title"></span>
                <span v-if="canDragIssue(issue)" class="bar-handle bar-handle-start" data-edge="start"></span>
                <span v-if="issue.scheduleDelay?.totalDays" class="bar-delay" :title="delayTitle(issue)">+{{ issue.scheduleDelay.totalDays }}d</span>
                <span class="bar-status">{{ statusLabelMap[issue.status] }}</span>
                <span class="bar-period">{{ barPeriod(issue) }}</span>
                <span v-if="canDragIssue(issue)" class="bar-handle bar-handle-end" data-edge="end"></span>
              </div>
            </div>
          </div>
        </div>
        </template>
      </div>
    </div>

    <IssueDetailModal v-if="selectedIssue" :issue="selectedIssue" @close="selectedIssue = null" @switch-issue="(i) => selectedIssue = i" @filter-tag="(tag) => router.push(issueStore.readOnly ? { path: issueStore.publicBasePath, query: { tag } } : { path: '/issues', query: { tag } })" />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { useIssueStore } from '@/stores/issueStore'
import { useOrgStore } from '@/stores/orgStore'
import type { Issue, IssueStatus } from '@/types/issue'
import { statusLabelMap, statusToneMap, statusHexMap, formatShortDate, getStatusCategory, countOpenStatusMap, categoryIcon } from '@/utils/issue'
import { navIcon, actionIcon } from '@/utils/uiIcons'
import HeaderFilter from '@/components/HeaderFilter.vue'
import AssigneeFilter from '@/components/AssigneeFilter.vue'
import ProjectPicker from '@/components/ProjectPicker.vue'
import IssueDetailModal from '@/components/IssueDetailModal.vue'
import { useOpenIssue } from '@/composables/useOpenIssue'
import LoadingInline from '@/components/LoadingInline.vue'
import Skeleton from '@/components/Skeleton.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import GanttCalendar from '@/components/GanttCalendar.vue'
import { formatDate } from '@/i18n/format'
import { useWorkloadCheck } from '@/composables/useWorkloadCheck'
import { useIssuePermission } from '@/composables/useIssuePermission'
import { toYmd, createdSpan } from '@/utils/workCalendar'
import { formatWorkTime } from '@/utils/workTime'
import { getPluginCalendar, listPluginBadges, type PluginIssueBadge } from '@/api/plugins'

// `embed`: shown inside another screen (a plugin's it.ui.openCalendar modal) — calendar mode only,
// no header tabs, nothing written to the URL or to the page's own settings. Its issues come from the
// plugin (target projects + target teams' work anywhere), not from the viewer's own projects.
const props = defineProps<{ embed?: { pluginId: string } }>()
const embed = computed(() => props.embed)

const { t, locale } = useI18n()
const issueStore = useIssueStore()
const router = useRouter()
const route = useRoute()

// Readiness flag for teleporting into the header project slot (.header-project-slot) — only teleport once the target exists in the DOM.
// Landing here directly via refresh can leave the shell's slot missing, and Teleport would mount against a null target and crash.
const headerSlotReady = ref(false)
onMounted(async () => {
  reloadMonthIssues() // load issues on first entry — relying on the watch(viewStart/issues.length) trigger alone leaves a blank screen
  for (let i = 0; i < 10; i++) {
    if (typeof document !== 'undefined' && document.querySelector('.header-project-slot')) break
    await nextTick()
  }
  headerSlotReady.value = true
})

const releaseDisplayCode = (release: any) => {
  const prefix = issueStore.getProjectById(release.projectId)?.prefix
  return prefix ? `${prefix}/${release.code}` : release.code
}

// Clicking a release opens the release page. A single-project public view (/public/:prefix) uses the public release route;
// everything else — signed in, or org-level anonymous readOnly — uses the regular one, with the push wrapper injecting the slug.
const goToRelease = (release: any) => {
  const query = { release: release.code, releasePrefix: issueStore.getProjectById(release.projectId)?.prefix || '' }
  if (issueStore.readOnly && !issueStore.publicOrgSlug) {
    router.push({ name: 'public-releases', params: { prefix: issueStore.publicPrefix }, query })
  } else {
    router.push({ name: 'releases', query })
  }
}
const activeProject = ref('')
// Project scope lives in the URL (?project=<id>) so the sidebar project list can drive this view
// the same way it drives the issue list.
const applyProjectFromUrl = () => {
  const q = String(route.query.project || '')
  if (!q) { activeProject.value = ''; return }
  const match = issueStore.userProjects.find(p => p.id === q || p.prefix === q)
  activeProject.value = match ? match.id : q
}
if (!props.embed) {
  applyProjectFromUrl()
  watch(() => route.query.project, () => applyProjectFromUrl())
  watch(activeProject, (v) => {
    if (String(route.query.project || '') === v) return
    const query: Record<string, any> = { ...route.query }
    if (v) query.project = v
    else delete query.project
    router.replace({ query })
  })
}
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
const filterAssignee = ref<string[]>([])
const ganttAssignees = computed(() => {
  if (activeProject.value) return issueStore.getAssigneesForProject(activeProject.value)
  const projIds = new Set(issueStore.userProjects.map(p => p.id))
  const inProj = (a: any) => (a.projectIds || []).some((pid: string) => projIds.has(pid))
  const list = (issueStore.isMasterUser ? issueStore.assignees : issueStore.assignees.filter(inProj))
    .filter(a => a.active !== false)
  return issueStore.sortAssigneesByAffinity(list)
})
// category chip filter (same UX as the chips at the top of issue list). default: todo + in-progress
const filterStatusCategory = ref<string[]>((() => {
  try {
    const saved = localStorage.getItem('gantt-filterStatusCategory')
    if (saved) return JSON.parse(saved)
  } catch { /* ignore */ }
  return ['todo', 'doing']
})())
watch(filterStatusCategory, (v) => { try { localStorage.setItem('gantt-filterStatusCategory', JSON.stringify(v)) } catch { /* ignore */ } }, { deep: true })
const allStatusCategories = computed(() => {
  const cats = new Set<string>()
  for (const s of issueStore.statusOptions) {
    const c = getStatusCategory(s)
    if (c) cats.add(c)
  }
  const ordered = ['todo', 'doing', 'done'].filter(c => cats.has(c))
  const extras = [...cats].filter(c => !['todo', 'doing', 'done'].includes(c))
  return [...ordered, ...extras]
})
const isCatActive = (cat: string) => filterStatusCategory.value.includes(cat)
const toggleCatChip = (cat: string) => {
  const cur = filterStatusCategory.value
  filterStatusCategory.value = cur.includes(cat) ? cur.filter(c => c !== cat) : [...cur, cat]
}
const categoryClass = (cat: string) => cat === 'todo' ? 'todo' : cat === 'doing' ? 'doing' : cat === 'done' ? 'done' : 'other'
const catLabel = (cat: string) => {
  const cls = categoryClass(cat)
  return cls === 'other' ? cat : t(`category.${cls}`)
}
const isStatusPassing = (s: string) => filterStatusCategory.value.length === 0 || filterStatusCategory.value.includes(getStatusCategory(s))
// status filter open state
const assigneeFilterOpen = ref(false)
const assigneeFilterOptions = computed(() => ganttAssignees.value.map(a => ({ value: a.id, label: a.name, teamId: a.teamId })))

const closeAssigneeFilter = () => { assigneeFilterOpen.value = false }
onMounted(() => { document.addEventListener('click', closeAssigneeFilter) })
onUnmounted(() => { document.removeEventListener('click', closeAssigneeFilter) })
const selectedIssue = ref<Issue | null>(null)
// Page view mode navigates to the dedicated page; otherwise the usual modal.
const openIssue = useOpenIssue((i) => { selectedIssue.value = i })
const { checkWorkload } = useWorkloadCheck()
const orgStore = useOrgStore()

// push to history when popup opens, close on back navigation
watch(selectedIssue, (val, old) => {
  if (val && !old) history.pushState({ modal: true }, '')
})
const onPopState = () => {
  if (selectedIssue.value) { selectedIssue.value = null }
}
onMounted(() => window.addEventListener('popstate', onPopState))
onUnmounted(() => window.removeEventListener('popstate', onPopState))

// fetch only the issues needed for the current month
const monthIssues = ref<Issue[]>([])
const ganttLoading = ref(false)
let monthReqSeq = 0
const reloadMonthIssues = async () => {
  const seq = ++monthReqSeq
  ganttLoading.value = true
  try {
    const statusList = issueStore.statusOptions.filter(s => isStatusPassing(s))
    const allStatusShown = statusList.length === issueStore.statusOptions.length
    const params: Record<string, string | number | undefined> = {
      page: 1,
      pageSize: 500,
      startBefore: monthEnd.value || undefined,
      endAfter: monthStart.value || undefined,
      status: !allStatusShown ? statusList.join(',') : undefined,
      assigneeId: filterAssignee.value.length ? filterAssignee.value.join(',') : undefined,
      projectId: activeProject.value || (issueStore.userProjects.length ? issueStore.userProjects.map(p => p.id).join(',') : undefined),
    }
    // Embedded in a plugin: the plugin decides what is on it. Status and assignee filters still apply
    // on screen (filteredIssues).
    // Issues with no dates fail the date-range filter, so they come from a second query over their
    // creation date (IST-102). A day of margin on each side covers the UTC/local shift of createdAt.
    const undated = byCreated.value && !props.embed && monthStart.value && monthEnd.value
      ? issueStore.searchIssuesPaged({ ...params, startBefore: undefined, endAfter: undefined, createdAfter: shiftYmd(monthStart.value, -1), createdBefore: shiftYmd(monthEnd.value, 2) })
      : null
    const loaded = props.embed
      ? (monthStart.value && monthEnd.value ? await getPluginCalendar(props.embed.pluginId, monthStart.value, monthEnd.value) : [])
      : ((await issueStore.searchIssuesPaged(params)).items as Issue[])
    const extra = undated ? ((await undated).items as Issue[]) : []
    const seen = new Set(loaded.map(i => i.id))
    const items = [...loaded, ...extra.filter(i => !seen.has(i.id))].filter(i => !!i.endDate || (byCreated.value && !!createdSpan(i)))

    if (seq === monthReqSeq) monthIssues.value = items
  } catch (e) { console.error('Failed to load gantt issues:', e) }
  finally { if (seq === monthReqSeq) ganttLoading.value = false }
}

const statusColorMap: Record<string, string> = {
  neutral: 'var(--neutral-400)',
  info: 'var(--info-base)',
  primary: 'var(--bar-primary, var(--primary-500))',
  warning: 'var(--warning-base)',
  success: 'var(--success-base)',
  danger: 'var(--danger-base)',
}

const getStatusColor = (status: string) => statusColorMap[statusToneMap[status as IssueStatus] ?? ''] ?? 'var(--neutral-400)'


const CELL_WIDTH_PX = 24
const INFO_COL_PX = 230

const pad = (n: number) => String(n).padStart(2, '0')
const now = new Date()
const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`

// used for the toolbar month label (updated on scroll and also directly on moveMonth)
const currentYear = ref(now.getFullYear())
const currentMonth = ref(now.getMonth())
const monthLabel = computed(() => formatDate(new Date(currentYear.value, currentMonth.value, 1), { year: 'numeric', month: 'long' }))

// rendered visible range — expands infinitely from both ends
const initialMonth = new Date(now.getFullYear(), now.getMonth(), 1)
const viewStart = ref(new Date(initialMonth.getFullYear(), initialMonth.getMonth() - 1, 1))
const viewEnd = ref(new Date(initialMonth.getFullYear(), initialMonth.getMonth() + 2, 0))

interface Day { date: string; day: number; name: string; isToday: boolean; isWeekend: boolean; isMonthStart: boolean; year: number; month: number; holiday: string }

// Org public holidays (IST-65), shaded like weekends.
const holidayMap = computed(() => new Map((orgStore.activeMembership?.holidays ?? []).map((h) => [h.date, h.name || t('views.gantt.holiday')])))

const days = computed((): Day[] => {
  const names = [t('views.gantt.weekDays.sun'), t('views.gantt.weekDays.mon'), t('views.gantt.weekDays.tue'), t('views.gantt.weekDays.wed'), t('views.gantt.weekDays.thu'), t('views.gantt.weekDays.fri'), t('views.gantt.weekDays.sat')]
  const result: Day[] = []
  const cur = new Date(viewStart.value)
  while (cur <= viewEnd.value) {
    const y = cur.getFullYear(), mo = cur.getMonth(), d = cur.getDate()
    const dow = cur.getDay()
    const dateStr = `${y}-${pad(mo + 1)}-${pad(d)}`
    result.push({
      date: dateStr,
      day: d,
      name: names[dow]!,
      isToday: dateStr === todayStr,
      isWeekend: dow === 0 || dow === 6,
      isMonthStart: d === 1,
      year: y,
      month: mo,
      holiday: holidayMap.value.get(dateStr) || '',
    })
    cur.setDate(cur.getDate() + 1)
  }
  return result
})

const monthStart = computed(() => days.value[0]?.date ?? '')
const monthEnd = computed(() => days.value[days.value.length - 1]?.date ?? '')

// monthly groups (for month labels in the header — absolute position, pixel-aligned with day-cells)
const monthGroups = computed(() => {
  const groups: { year: number; month: number; days: number; label: string; offset: number }[] = []
  let offset = 0
  for (const d of days.value) {
    const last = groups[groups.length - 1]
    if (!last || last.year !== d.year || last.month !== d.month) {
      groups.push({ year: d.year, month: d.month, days: 1, label: formatDate(new Date(d.year, d.month, 1), { year: 'numeric', month: 'short' }), offset })
    } else {
      last.days++
    }
    offset++
  }
  return groups
})

const ganttBodyEl = ref<HTMLElement | null>(null)

const updateVisibleMonth = () => {
  const el = ganttBodyEl.value
  if (!el || !days.value.length) return
  // info-col is sticky, so center of the date area = scrollLeft + (clientWidth - INFO_COL_PX) / 2
  const visibleW = Math.max(0, el.clientWidth - INFO_COL_PX)
  const centerX = el.scrollLeft + visibleW / 2
  const idx = Math.max(0, Math.min(days.value.length - 1, Math.floor(centerX / CELL_WIDTH_PX)))
  const d = days.value[idx]
  if (d) { currentYear.value = d.year; currentMonth.value = d.month }
}

let extendingPrev = false
let extendingNext = false
const onBodyScroll = () => {
  const el = ganttBodyEl.value
  if (!el) return
  updateVisibleMonth()
  const THRESHOLD = 200
  if (!extendingPrev && el.scrollLeft < THRESHOLD) {
    extendingPrev = true
    const before = el.scrollWidth
    const ns = new Date(viewStart.value)
    ns.setMonth(ns.getMonth() - 1)
    viewStart.value = ns
    nextTick(() => {
      const added = el.scrollWidth - before
      el.scrollLeft += added
      extendingPrev = false
    })
  }
  if (!extendingNext && el.scrollLeft + el.clientWidth > el.scrollWidth - THRESHOLD) {
    extendingNext = true
    const ne = new Date(viewEnd.value)
    ne.setMonth(ne.getMonth() + 2, 0) // last day of the following month
    viewEnd.value = ne
    nextTick(() => { extendingNext = false })
  }
}

const ensureDateInRange = (dateStr: string) => {
  if (!days.value.length) return
  if (dateStr < monthStart.value) {
    const [y, m] = dateStr.split('-').map(Number)
    viewStart.value = new Date(y!, m! - 1, 1)
  } else if (dateStr > monthEnd.value) {
    const [y, m] = dateStr.split('-').map(Number)
    viewEnd.value = new Date(y!, m!, 0)
  }
}

const scrollToDate = (dateStr: string, behavior: ScrollBehavior = 'smooth') => {
  ensureDateInRange(dateStr)
  if (viewMode.value === 'calendar') {
    nextTick(() => calRef.value?.scrollToDate(dateStr, behavior))
    return
  }
  nextTick(() => {
    const el = ganttBodyEl.value
    if (!el) return
    const idx = days.value.findIndex(d => d.date === dateStr)
    if (idx < 0) return
    const visibleW = Math.max(0, el.clientWidth - INFO_COL_PX)
    const target = idx * CELL_WIDTH_PX - visibleW / 2 + CELL_WIDTH_PX / 2
    el.scrollTo({ left: Math.max(0, target), behavior })
  })
}

// The issue under the pointer, in the list or as a bar — both sides light up together. Only a hover
// from the list dims the other bars; pointing at a bar just outlines it.
const hoverId = ref<string | null>(null)
const hoverFrom = ref<'list' | 'bar' | null>(null)
const hoverFromList = computed(() => !!hoverId.value && hoverFrom.value === 'list')
const setHover = (id: string | null, from: 'list' | 'bar' | null = null) => {
  hoverId.value = id
  hoverFrom.value = id ? from : null
}

// One button cycles what the timeline shows: both → releases only → issues only → both.
const showMode = computed<'both' | 'releases' | 'issues'>(() =>
  showReleases.value && !showIssues.value ? 'releases' : showIssues.value && !showReleases.value ? 'issues' : 'both')
// Only issues the daily quota pushed (they carry scheduleDelay), kept per browser.
const onlyDelayed = ref<boolean>((() => { try { return localStorage.getItem('gantt-onlyDelayed') === '1' } catch { return false } })())
watch(onlyDelayed, (v) => { try { localStorage.setItem('gantt-onlyDelayed', v ? '1' : '0') } catch { /* ignore */ } })
// Issues with no dates placed on their creation day (IST-102). Off by default so the screen keeps
// showing only real schedules until asked; kept per browser like the other chips.
const byCreated = ref<boolean>((() => { try { return localStorage.getItem('gantt-byCreated') === '1' } catch { return false } })())
watch(byCreated, (v) => { try { localStorage.setItem('gantt-byCreated', v ? '1' : '0') } catch { /* ignore */ } })

const cycleShow = () => {
  const next = showMode.value === 'both' ? 'releases' : showMode.value === 'releases' ? 'issues' : 'both'
  showReleases.value = next !== 'issues'
  showIssues.value = next !== 'releases'
}

// Collapsed assignee groups (by group key), kept per browser.
const collapsedGroups = ref<string[]>((() => { try { return JSON.parse(localStorage.getItem('gantt-collapsedGroups') || '[]') } catch { return [] } })())
const isGroupCollapsed = (key: string) => collapsedGroups.value.includes(key)
const toggleGroup = (key: string) => {
  collapsedGroups.value = isGroupCollapsed(key) ? collapsedGroups.value.filter((k) => k !== key) : [...collapsedGroups.value, key]
  try { localStorage.setItem('gantt-collapsedGroups', JSON.stringify(collapsedGroups.value)) } catch { /* ignore */ }
}
const groupRows = (g: { key: string; issues: Issue[] }) => (groupByAssignee.value && isGroupCollapsed(g.key) ? [] : g.issues)
// The calendar list puts unassigned issues first — they are the ones waiting for someone to take
// them (a plugin's request arrives unassigned). Grouped: the unassigned group leads; flat: they do.
const calendarGroups = computed(() => {
  const groups = issueGroups.value
  if (groupByAssignee.value) return [...groups.filter((g) => !g.id), ...groups.filter((g) => !!g.id)]
  return groups.map((g) => ({ ...g, issues: [...g.issues.filter((i) => !i.assigneeId), ...g.issues.filter((i) => !!i.assigneeId)] }))
})
// The calendar shows what the list shows: issues of collapsed groups drop out of it too. An issue with
// only a due date is drawn on that day.
const calendarIssues = computed(() =>
  calendarGroups.value.flatMap((g) => groupRows(g)).map((i) => (i.startDate ? i : { ...i, startDate: i.endDate })),
)

// Badges the org's plugins declare on their own pluginData (manifest issueBadges) — "끼워넣기"
// for a design request asked to jump the queue.
const badgeRules = ref<{ pluginId: string; rules: PluginIssueBadge[] }[]>([])
onMounted(async () => {
  try { badgeRules.value = await listPluginBadges() } catch { badgeRules.value = [] }
})
const badgesOf = (issue: Issue): string[] => {
  const out: string[] = []
  for (const { pluginId, rules } of badgeRules.value) {
    const data = issue.pluginData?.[pluginId]
    if (!data) continue
    for (const r of rules) if (data[r.field] === r.equals) out.push(r.label)
  }
  return out
}

// Group the issue list by assignee (persisted). Groups follow the assignee's name; unassigned last.
const groupByAssignee = ref<boolean>((() => { try { return localStorage.getItem('gantt-groupByAssignee') === '1' } catch { return false } })())
watch(groupByAssignee, (v) => { try { localStorage.setItem('gantt-groupByAssignee', v ? '1' : '0') } catch { /* ignore */ } })
const issueGroups = computed(() => {
  if (!groupByAssignee.value) return [{ key: 'all', id: '', name: '', issues: visibleIssues.value }]
  const map = new Map<string, Issue[]>()
  for (const i of visibleIssues.value) {
    const id = i.assigneeId || ''
    if (!map.has(id)) map.set(id, [])
    map.get(id)!.push(i)
  }
  return [...map.entries()]
    .map(([id, issues]) => ({ key: id || '__none__', id, name: id ? issueStore.getAssigneeName(id) : t('views.gantt.unassigned'), issues }))
    .sort((a, b) => (!a.id ? 1 : !b.id ? -1 : a.name.localeCompare(b.name)))
})

// ── View mode: timeline / calendar (IST-65) ──
type ViewMode = 'timeline' | 'calendar'
const viewMode = ref<ViewMode>((() => {
  if (props.embed) return 'calendar'
  try { return localStorage.getItem('gantt-viewMode') === 'calendar' ? 'calendar' : 'timeline' } catch { return 'timeline' }
})())
const calRef = ref<InstanceType<typeof GanttCalendar> | null>(null)
const calHighlightId = ref<string | null>(null)

// Grows the loaded range by a month at either end as the calendar nears it.
const extendRange = (dir: -1 | 1) => {
  if (dir < 0) viewStart.value = new Date(viewStart.value.getFullYear(), viewStart.value.getMonth() - 1, 1)
  else viewEnd.value = new Date(viewEnd.value.getFullYear(), viewEnd.value.getMonth() + 2, 0)
}

// Leave of the people whose issues are on screen, per date — the calendar cannot hatch a cell per
// row the way the timeline does, so it names them in the day header instead.
const calLeaves = computed(() => {
  const out = new Map<string, { name: string; label: string }[]>()
  const ids = new Set(visibleIssues.value.flatMap((i) => (i.assigneeIds?.length ? i.assigneeIds : [i.assigneeId]).filter(Boolean)))
  for (const id of ids) {
    const a = assigneeById.value.get(id)
    for (const [date, kind] of Object.entries(a?.workDayOverrides || {})) {
      if (kind === 'work') continue
      const list = out.get(date) || []
      list.push({ name: a!.name, label: `${a!.name} ${t(`views.gantt.leaveShort.${kind}`)}` })
      out.set(date, list)
    }
  }
  return out
})
const calReleases = computed(() => visibleReleases.value.map((r) => ({ id: r.id, code: r.code, title: r.title, date: r.scheduledDate })))

const focusOnCalendar = (issue: Issue) => {
  const date = issue.startDate || issue.endDate || (byCreated.value ? createdSpan(issue)?.[0] : undefined)
  calHighlightId.value = issue.id
  if (date) scrollToDate(date, 'smooth')
}

const moveMonth = (d: number) => {
  const target = new Date(currentYear.value, currentMonth.value + d, 1)
  currentYear.value = target.getFullYear()
  currentMonth.value = target.getMonth()
  scrollToDate(`${target.getFullYear()}-${pad(target.getMonth() + 1)}-01`, 'smooth')
}
const goToToday = () => { scrollToDate(todayStr, 'smooth') }

const filteredIssues = computed(() => {
  let list = monthIssues.value
  if (activeProject.value) list = list.filter(i => i.projectId === activeProject.value)
  if (filterAssignee.value.length) {
    const set = new Set(filterAssignee.value)
    list = list.filter(i => set.has(i.assigneeId))
  }
  list = list.filter(i => isStatusPassing(i.status))
  if (onlyDelayed.value) list = list.filter(i => (i.scheduleDelay?.totalDays || 0) > 0)
  return list.filter(i => {
    const span = i.endDate ? [i.startDate || i.endDate, i.endDate] : byCreated.value ? createdSpan(i) : null
    return !!span && span[1]! >= monthStart.value && span[0]! <= monthEnd.value
  })
})

// ── sorting ──
type SortMode = 'createdAtDesc' | 'createdAtAsc' | 'startDateAsc' | 'startDateDesc' | 'endDateAsc' | 'endDateDesc' | 'priorityHigh' | 'priorityLow'
const VALID_SORT_MODES: SortMode[] = ['createdAtDesc', 'createdAtAsc', 'startDateAsc', 'startDateDesc', 'endDateAsc', 'endDateDesc', 'priorityHigh', 'priorityLow']
const sortMode = ref<SortMode>((() => {
  try {
    const v = localStorage.getItem('gantt-sortMode') as SortMode | null
    if (v && VALID_SORT_MODES.includes(v)) return v
  } catch { /* ignore */ }
  return 'createdAtDesc'
})())
watch(sortMode, (v) => { try { localStorage.setItem('gantt-sortMode', v) } catch { /* ignore */ } })

// display filter (release / issue) — persisted locally
const readShowFlag = (key: string) => {
  try { const v = localStorage.getItem(key); if (v === '0' || v === 'false') return false } catch { /* ignore */ }
  return true
}
const showReleases = ref<boolean>(readShowFlag('gantt-showReleases'))
const showIssues = ref<boolean>(readShowFlag('gantt-showIssues'))
watch(showReleases, (v) => { try { localStorage.setItem('gantt-showReleases', v ? '1' : '0') } catch { /* ignore */ } })
watch(showIssues, (v) => { try { localStorage.setItem('gantt-showIssues', v ? '1' : '0') } catch { /* ignore */ } })

const PRIORITY_ORDER: Record<string, number> = { urgent: 0, critical: 1, high: 2, medium: 3, low: 4 }

const visibleIssues = computed(() => {
  if (!showIssues.value) return []
  const list = [...filteredIssues.value]
  const m = sortMode.value
  list.sort((a, b) => {
    if (m === 'createdAtDesc' || m === 'createdAtAsc') {
      const dir = m === 'createdAtAsc' ? 1 : -1
      const va = a.createdAt || '', vb = b.createdAt || ''
      if (va === vb) return 0
      return va < vb ? -1 * dir : 1 * dir
    }
    if (m === 'startDateAsc' || m === 'startDateDesc') {
      // Issues without a start date go last either way; ties fall back to the end date.
      const dir = m === 'startDateAsc' ? 1 : -1
      const va = a.startDate || '', vb = b.startDate || ''
      if (!va || !vb) return va === vb ? 0 : va ? -1 : 1
      if (va !== vb) return va < vb ? -1 * dir : 1 * dir
      return (a.endDate || '').localeCompare(b.endDate || '') * dir
    }
    if (m === 'endDateAsc' || m === 'endDateDesc') {
      const dir = m === 'endDateAsc' ? 1 : -1
      const va = a.endDate || '', vb = b.endDate || ''
      if (va === vb) return 0
      return va < vb ? -1 * dir : 1 * dir
    }
    // priority
    const dir = m === 'priorityHigh' ? 1 : -1
    const va = PRIORITY_ORDER[a.priority] ?? 9
    const vb = PRIORITY_ORDER[b.priority] ?? 9
    return (va - vb) * dir
  })
  return list
})

// ── releases (current month + project filter) ──
const visibleReleases = computed(() => {
  if (!showReleases.value) return []
  const ms = monthStart.value, me = monthEnd.value
  if (!ms || !me) return []
  const userProjIds = new Set(issueStore.userProjects.map(p => p.id))
  return issueStore.releases
    .filter(r => r.scheduledDate && r.scheduledDate >= ms && r.scheduledDate <= me)
    .filter(r => activeProject.value ? r.projectId === activeProject.value : userProjIds.has(r.projectId))
    .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate))
})

const getReleaseBarStyle = (scheduledDate: string) => {
  const ms = monthStart.value
  const total = days.value.length
  const idx = diffDays(ms, scheduledDate)
  if (idx < 0 || idx >= total) return null
  return { left: idx * CELL_WIDTH_PX + 1 + 'px', width: CELL_WIDTH_PX - 2 + 'px' }
}

// Releases default to one packed row; expanding gives each release its own row. Persisted locally.
const releasesCollapsed = ref<boolean>((() => {
  try { return localStorage.getItem('gantt-releases-collapsed') !== '0' } catch { return true }
})())
const toggleReleasesCollapsed = () => {
  releasesCollapsed.value = !releasesCollapsed.value
  try { localStorage.setItem('gantt-releases-collapsed', releasesCollapsed.value ? '1' : '0') } catch { /* ignore */ }
}

// Bars for the packed row. Releases sharing a date are split vertically (thin, label-less) so they
// stay distinguishable instead of stacking on top of each other.
const REL_BAR_HEIGHT_PX = 26
const collapsedReleaseBars = computed(() => {
  const byDate = new Map<string, typeof visibleReleases.value>()
  for (const r of visibleReleases.value) {
    const list = byDate.get(r.scheduledDate) || []
    list.push(r)
    byDate.set(r.scheduledDate, list)
  }
  const out: { release: any; stacked: boolean; style: Record<string, string> }[] = []
  for (const [date, group] of byDate) {
    const base = getReleaseBarStyle(date)
    if (!base) continue
    const n = group.length
    if (n === 1) { out.push({ release: group[0], stacked: false, style: base }); continue }
    const gap = 2
    const h = Math.max(4, (REL_BAR_HEIGHT_PX - gap * (n - 1)) / n)
    group.forEach((r, i) => {
      const offset = -REL_BAR_HEIGHT_PX / 2 + i * (h + gap)
      out.push({
        release: r,
        stacked: true,
        style: { ...base, height: h + 'px', top: `calc(50% + ${offset}px)` },
      })
    })
  }
  return out
})

watch([viewStart, viewEnd, activeProject, filterAssignee, filterStatusCategory, byCreated], () => reloadMonthIssues(), { deep: true })
watch(() => issueStore.issues.length, () => reloadMonthIssues())
watch(() => issueStore.issueMutationCount, () => reloadMonthIssues())
onMounted(() => {
  reloadMonthIssues()
  nextTick(() => {
    scrollToDate(todayStr, 'auto')
    updateVisibleMonth()
  })
})
// The timeline body is re-created whenever the view mode switches back to it, so the scroll
// listener follows the element rather than being attached once on mount.
watch(ganttBodyEl, (el, old) => {
  old?.removeEventListener('scroll', onBodyScroll)
  el?.addEventListener('scroll', onBodyScroll, { passive: true })
})
onUnmounted(() => {
  if (ganttBodyEl.value) ganttBodyEl.value.removeEventListener('scroll', onBodyScroll)
})
// Switching modes keeps the month the user was looking at.
watch(viewMode, (v) => {
  if (!props.embed) { try { localStorage.setItem('gantt-viewMode', v) } catch { /* ignore */ } }
  const ym = `${currentYear.value}-${pad(currentMonth.value + 1)}`
  const target = todayStr.startsWith(ym) ? todayStr : `${ym}-01`
  nextTick(() => scrollToDate(target, 'auto'))
})
watch(() => issueStore.issueMutationCount, () => { issueStore.loadDashboardStats({ force: true }).catch(() => {}) })

const refreshing = ref(false)
const refresh = async () => {
  if (refreshing.value) return
  refreshing.value = true
  try {
    await issueStore.refreshMeta()
    await reloadMonthIssues()
  } catch (e) { console.error(e) }
  setTimeout(() => { refreshing.value = false }, 500)
}
// view:refresh event dispatched by the App.vue header refresh button → calls the local refresh handler.
const onViewRefresh = () => { refresh() }
onMounted(() => window.addEventListener('view:refresh', onViewRefresh))
onUnmounted(() => window.removeEventListener('view:refresh', onViewRefresh))

// Dates the bar is drawn with. For todo items without start/due dates, createdAt stands in as a
// 1-day bar.
const barDates = (issue: Issue): { startDate: string; endDate: string } | null => {
  let s = issue.startDate
  let e = issue.endDate
  if ((!s || !e) && getStatusCategory(issue.status) === 'todo' && issue.createdAt) {
    const created = issue.createdAt.slice(0, 10)
    s = s || created
    e = e || created
  }
  if (s && e) return { startDate: s, endDate: e }
  const span = byCreated.value ? createdSpan(issue) : null
  return span ? { startDate: span[0], endDate: span[1] } : null
}
// The bar stands on the creation date, not on a schedule (IST-102).
const isEstimated = (issue: Issue) => byCreated.value && !!createdSpan(issue)

// ── Drag to reschedule (IST-65) ──
// Dragging the bar moves both dates; dragging its left/right edge moves only the start/end date.
// The new dates go through the daily workload check before they are saved.
type DragEdge = 'move' | 'start' | 'end'
const drag = ref<{ id: string; edge: DragEdge; startX: number; delta: number } | null>(null)
const canDrag = computed(() => !issueStore.readOnly && !props.embed)
const { canEditIssue } = useIssuePermission()
// Rescheduling edits the issue, so only bars the user may edit drag (IST-72).
const canDragIssue = (issue: Issue) => canDrag.value && canEditIssue(issue)
// The dropped bar stays at its new dates and shimmers until the save and the reload are done.
const savingId = ref<string | null>(null)
let suppressClick = false

const shiftYmd = (ymd: string, n: number) => {
  const d = new Date(`${ymd}T00:00:00`)
  d.setDate(d.getDate() + n)
  return toYmd(d)
}

const dragDates = (issue: Issue) => {
  const base = barDates(issue)!
  const d = drag.value
  if (!d || d.id !== issue.id || !d.delta) return base
  if (d.edge === 'move') return { startDate: shiftYmd(base.startDate, d.delta), endDate: shiftYmd(base.endDate, d.delta) }
  if (d.edge === 'start') {
    const s = shiftYmd(base.startDate, d.delta)
    return { startDate: s > base.endDate ? base.endDate : s, endDate: base.endDate }
  }
  const e = shiftYmd(base.endDate, d.delta)
  return { startDate: base.startDate, endDate: e < base.startDate ? base.startDate : e }
}

const onBarPointerDown = (ev: PointerEvent, issue: Issue) => {
  if (!canDragIssue(issue) || savingId.value || ev.button !== 0 || !barDates(issue)) return
  const edge = ((ev.target as HTMLElement).dataset.edge as DragEdge | undefined) || 'move'
  const el = ev.currentTarget as HTMLElement
  el.setPointerCapture(ev.pointerId)
  drag.value = { id: issue.id, edge, startX: ev.clientX, delta: 0 }
  const onMove = (e: PointerEvent) => {
    if (drag.value) drag.value.delta = Math.round((e.clientX - drag.value.startX) / CELL_WIDTH_PX)
  }
  const onUp = () => {
    el.removeEventListener('pointermove', onMove)
    el.removeEventListener('pointerup', onUp)
    el.removeEventListener('pointercancel', onUp)
    const d = drag.value
    if (!d || !d.delta) { drag.value = null; return }
    suppressClick = true // the click that follows a drag must not open the issue
    commitDrag(issue, dragDates(issue))
  }
  el.addEventListener('pointermove', onMove)
  el.addEventListener('pointerup', onUp)
  el.addEventListener('pointercancel', onUp)
}

const onBarClick = (issue: Issue) => {
  if (suppressClick) { suppressClick = false; return }
  openIssue(issue)
}

const commitDrag = async (issue: Issue, next: { startDate: string; endDate: string }) => {
  savingId.value = issue.id
  try {
    const res = await checkWorkload({ ...issue, ...next })
    if (res === false) return
    const dates = res?.dates || next
    await issueStore.updateIssue(issue.id, dates as Partial<Issue>, issue.projectId)
    await res?.apply({ issueId: issue.id, code: issue.code, title: issue.title })
    // Hold the bar until the rows carry the saved dates, so it does not snap back in between.
    await reloadMonthIssues()
  } catch (e) {
    console.error(e)
  } finally {
    drag.value = null
    savingId.value = null
  }
}

// Per-row marks for the issue's assignee: leave (full/half/quarter day), days their weekly pattern
// skips, and weekend days they work.
const assigneeById = computed(() => new Map(issueStore.assignees.map((a) => [a.id, a])))
const LEAVE_CLASS: Record<string, string> = { off: 'leave-off', half: 'leave-half', quarter: 'leave-quarter', work: 'extra-work' }
const leaveKind = (issue: Issue, day: Day): string => {
  const a = issue.assigneeId ? assigneeById.value.get(issue.assigneeId) : undefined
  if (!a) return ''
  const o = a.workDayOverrides?.[day.date]
  if (o) return o
  if (day.holiday) return ''
  const weekdays = a.workWeekdays?.length ? a.workWeekdays : [1, 2, 3, 4, 5]
  const works = weekdays.includes(new Date(`${day.date}T00:00:00`).getDay())
  if (!works && !day.isWeekend) return 'off'
  if (works && day.isWeekend) return 'work'
  return ''
}
const leaveClass = (issue: Issue, day: Day) => LEAVE_CLASS[leaveKind(issue, day)] || ''
const leaveTitle = (issue: Issue, day: Day) => {
  const k = leaveKind(issue, day)
  if (k) return t(`views.userProfile.workSchedule.${k}`)
  return day.holiday || undefined
}

// Whether the assignee works that day: '' works, 'off' not at all (weekend off their pattern,
// holiday, leave), 'part' half/quarter day. Drawn as hatching inside the bars.
const offKind = (issue: Issue, date: string): '' | 'off' | 'part' => {
  const a = issue.assigneeId ? assigneeById.value.get(issue.assigneeId) : undefined
  const o = a?.workDayOverrides?.[date]
  if (o === 'work') return ''
  if (o === 'off') return 'off'
  if (o === 'half' || o === 'quarter') return 'part'
  if (holidayMap.value.has(date)) return 'off'
  const weekdays = a?.workWeekdays?.length ? a.workWeekdays : [1, 2, 3, 4, 5]
  return weekdays.includes(new Date(`${date}T00:00:00`).getDay()) ? '' : 'off'
}
const barHatches = (issue: Issue) => {
  const base = barDates(issue)
  if (!base) return []
  const { startDate: s, endDate: e } = dragDates(issue)
  const ms = monthStart.value
  const startIdx = Math.max(0, diffDays(ms, s))
  const out: { date: string; kind: string; left: number; title: string }[] = []
  for (let d = s; d <= e; d = shiftYmd(d, 1)) {
    const kind = offKind(issue, d)
    const idx = diffDays(ms, d)
    if (!kind || idx < 0 || idx >= days.value.length) continue
    const o = issue.assigneeId ? assigneeById.value.get(issue.assigneeId)?.workDayOverrides?.[d] : undefined
    out.push({ date: d, kind, left: (idx - startIdx) * CELL_WIDTH_PX - 1, title: o ? t(`views.userProfile.workSchedule.${o}`) : (holidayMap.value.get(d) || '') })
  }
  return out
}
const delayTitle = (issue: Issue) => {
  const d = issue.scheduleDelay
  if (!d) return ''
  return t('views.gantt.delayTitle', { days: d.totalDays, cause: d.causeCode || d.causeTitle || '-', from: d.from, to: d.to })
}

const getBarStyle = (issue: Issue) => {
  const ms = monthStart.value
  const total = days.value.length
  if (!barDates(issue)) return null
  const { startDate: s, endDate: e } = dragDates(issue)
  const startIdx = Math.max(0, diffDays(ms, s))
  const endIdx = Math.min(total - 1, diffDays(ms, e))
  if (endIdx < 0 || startIdx >= total) return null
  const left = startIdx * CELL_WIDTH_PX + 1
  const width = (endIdx - startIdx + 1) * CELL_WIDTH_PX - 2
  return {
    left: left + 'px',
    width: Math.max(width, CELL_WIDTH_PX * 0.6) + 'px',
    // Unassigned issues are outlined rather than filled.
    // Creation-date estimates: dashed outline over a faint fill, so they never pass for a schedule.
    ...(isEstimated(issue)
      ? { background: `color-mix(in srgb, ${getStatusColor(issue.status)} 18%, var(--neutral-0))`, border: `1.5px dashed ${getStatusColor(issue.status)}`, color: getStatusColor(issue.status) }
      : issue.assigneeId
      ? { background: getStatusColor(issue.status) }
      : { background: 'var(--neutral-0)', border: `1.5px solid ${getStatusColor(issue.status)}`, color: getStatusColor(issue.status) }),
  }
}

const diffDays = (from: string, to: string) => {
  const f = new Date(from), t = new Date(to)
  return Math.round((t.getTime() - f.getTime()) / 864e5)
}

const getCatColor = (issue: Issue) => {
  const proj = issueStore.getProjectById(issue.projectId)
  return proj?.color ?? issueStore.getAssigneeColor(issue.assigneeId)
}

const getWorkdayCount = (startDate: string, endDate: string) => {
  const start = new Date(startDate)
  const end = new Date(endDate)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return 0

  let count = 0
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const dow = d.getDay()
    if (dow !== 0 && dow !== 6) count++
  }
  return count
}

// The bar shows the issue's work time (IST-64) — "4h", "1d 4h". Issues without one fall back to
// the number of weekdays in their period.
const barPeriod = (issue: Issue) => {
  if (issue.workMinutes != null) return formatWorkTime(issue.workMinutes)
  const days = getWorkdayCount(issue.startDate, issue.endDate)
  if (days <= 0) return '0d'
  const weeks = Math.floor(days / 5)
  const remainder = days % 5
  if (weeks > 0 && remainder > 0) return `${weeks}w ${remainder}d`
  if (weeks > 0) return `${weeks}w`
  return `${remainder}d`
}
</script>

<style scoped lang="scss">
// ───────────── timeline (Gantt) styles ─────────────
// structure summary
//  .gantt-wrap
//    .tab-bar        — project tab
//    .toolbar        — month navigation / category chips / assignee filter
//    .gantt-container
//      .gantt-body   — horizontal + vertical scroll container
//        .gantt-header (sticky top, info-col sticky left)
//        .gantt-row * N (default/release)

$cell-width: 24px;
$row-min-height: 56px;
$info-col-width: 230px;
$info-col-width-sm: 150px;
$today-color: var(--primary-500);
$today-bg: rgba(var(--primary-rgb), 0.10);
$today-bg-strong: rgba(var(--primary-rgb), 0.12);
$weekend-bg: rgba(229, 53, 53, 0.04);
$weekend-bg-strong: rgba(229, 53, 53, 0.06);

.gantt-wrap {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  gap: var(--space-4);
}

// ───────────── project tab ─────────────
.tab-bar {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  padding: 0 var(--space-4);
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;

  &::-webkit-scrollbar { display: none; }
}
.tab-flex { flex: 1; }
.tab {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: var(--space-3) var(--space-4);
  font: inherit;
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--neutral-500);
  border: none;
  background: none;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  transition: all .15s;
  white-space: nowrap;
  flex-shrink: 0;

  &:hover { color: var(--neutral-800); }
  &.active {
    color: var(--primary-600);
    border-bottom-color: var(--primary-500);
    .tab-count { background: var(--primary-50); color: var(--primary-600); }
  }
}
.tab-dot { width: 10px; height: 10px; border-radius: var(--radius-sm); flex-shrink: 0; }
.tab-count {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  background: var(--neutral-100);
  padding: 0 6px;
  border-radius: var(--radius-full);
  color: var(--neutral-500);
}

// ───────────── toolbar ─────────────
.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-shrink: 0;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xs);
  padding: var(--space-3) var(--space-5);
}
.toolbar-left,
.toolbar-right { display: flex; align-items: center; gap: var(--space-3); }

.toolbar-right {
  :deep(.ac-wrap) { width: 80px; }
  :deep(.ac-input-wrap) { height: 24px; min-height: 24px; }
  :deep(.ac-input) {
    height: 24px;
    min-height: 24px;
    padding: 0 22px 0 10px;
    border-radius: var(--radius-full);
    background: var(--neutral-100);
    border: 1px solid transparent;
    color: var(--neutral-600);
    font-size: var(--text-xxs);
    font-weight: 500;
    &:focus {
      background: var(--neutral-0);
      border-color: var(--primary-300);
      box-shadow: 0 0 0 2px var(--primary-50);
    }
  }
  :deep(.ac-clear) { width: 14px; height: 14px; font-size: var(--text-xxs); right: 4px; }
}

.month-label {
  font-family: var(--font-display);
  font-size: var(--text-xl);
  min-width: 140px;
  text-align: center;
}
.btn-today {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  background: none;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--neutral-600);
  &:hover { background: var(--neutral-50); }
  .btn-today-icon { width: 13px; height: 13px; }
}
.gantt-loading-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 2px solid var(--neutral-200);
  border-top-color: var(--primary-500);
  animation: ganttLoadingSpin 0.8s linear infinite;
  flex-shrink: 0;
}
@keyframes ganttLoadingSpin { to { transform: rotate(360deg); } }
.field {
  padding: 5px 10px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  font: inherit;
  font-size: var(--text-sm);
  color: var(--neutral-800);
  outline: none;
  &:focus { border-color: var(--primary-400); box-shadow: 0 0 0 3px var(--primary-50); }
}
.field-assignee { max-width: 100px; }
.toolbar-sep { width: 1px; height: 20px; background: var(--neutral-200); flex-shrink: 0; }
.toolbar-stat { font-size: var(--text-sm); color: var(--neutral-500); font-family: var(--font-mono); }

// status category chips
.cat-chip-row { display: inline-flex; gap: var(--space-3); align-items: center; }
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
  transition: color .1s;

  .cat-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    border: 1.5px solid currentColor;
    box-sizing: border-box;
    transition: background .1s;
  }
  .cat-icon { width: 13px; height: 13px; }
  &:hover { color: var(--neutral-700); }
  &.active .cat-dot { background: currentColor; }
  &.cat-todo.active { color: var(--neutral-700); font-weight: 600; }
  &.cat-doing.active { color: var(--primary-600); font-weight: 600; }
  &.cat-done.active { color: var(--success-dark); font-weight: 600; }
}

// display toggle (release/issue) — second header row, icon-only
.show-chip {
  display: inline-flex; align-items: center; justify-content: center;
  width: 18px; height: 18px;
  padding: 0;
  border: none;
  background: none;
  color: var(--neutral-300);
  cursor: pointer;
  border-radius: var(--radius-sm);
  transition: color .1s, background .1s;
  .show-chip-icon { width: 12px; height: 12px; }
  &:hover { color: var(--neutral-600); background: var(--neutral-50); }
  &.active { color: var(--primary-600); }
}

// sort select
.gantt-sort-select {
  margin-left: auto;
  margin-right: 8px;
  font: inherit;
  font-size: var(--text-xs);
  height: 28px;
  padding: 2px 18px 2px 6px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-sm);
  background: var(--neutral-0);
  color: var(--neutral-700);
  text-transform: none;
  letter-spacing: 0;
  cursor: pointer;
  &:focus { outline: none; border-color: var(--primary-400); }
}

// ───────────── container + header + body ─────────────
.gantt-container {
  flex: 1;
  min-height: 0;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xs);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.gantt-body {
  flex: 1;
  overflow: auto;
}
.gantt-header {
  display: flex;
  border-bottom: 1px solid var(--neutral-100);
  background: var(--neutral-25);
  position: sticky;
  top: 0;
  z-index: 2;
  width: max-content;
  min-width: 100%;
}
.gantt-row {
  display: flex;
  border-bottom: 1px solid var(--neutral-50);
  min-height: $row-min-height;
  width: max-content;
  min-width: 100%;
  &:hover .info-col { background: var(--neutral-25); }
}
.empty-msg {
  padding: var(--space-8);
  position: sticky;
  left: 0;
}

// ───────────── left info column (sticky left) ─────────────
.info-col {
  width: $info-col-width;
  flex-shrink: 0;
  border-right: 1px solid var(--neutral-100);
  position: sticky;
  left: 0;
  z-index: 1;
  background: var(--neutral-0);
}
.gantt-header .info-col {
  background: var(--neutral-25);
  z-index: 3;
}
.gantt-row .info-col {
  padding: var(--space-2) var(--space-4);
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
}
.info-col-clickable { cursor: pointer; }

// ───────────── hover link between list and bars, assignee groups (IST-65) ─────────────
.gantt-row.is-hover .info-col,
.cal-list-row.is-hover {
  background: var(--primary-50);
  box-shadow: inset 3px 0 0 var(--primary-500);
}
.gantt-row.is-hover .timeline-col { background: color-mix(in srgb, var(--primary-500) 5%, transparent); }
.bar.bar-hover {
  box-shadow: 0 0 0 2px var(--primary-500);
  filter: brightness(1.1);
  z-index: 2;
}
.gantt-body.has-hover .bar:not(.bar-hover) { opacity: .5; }
.group-head { cursor: pointer; user-select: none; }
.group-chev { flex-shrink: 0; color: var(--neutral-500); transition: transform .15s; }
.group-head.collapsed .group-chev { transform: rotate(-90deg); }
// Days the assignee does not (fully) work, hatched inside the bar.
.bar-hatch {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 24px;
  pointer-events: auto;
  &.bar-hatch-off { background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--neutral-0) 55%, transparent) 0 3px, transparent 3px 7px); }
  &.bar-hatch-part { background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--neutral-0) 30%, transparent) 0 3px, transparent 3px 9px); }
}
.bar-unassigned .bar-hatch-off { background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--neutral-400) 35%, transparent) 0 3px, transparent 3px 7px); }
// Pushed by the daily quota: "+2d" in red, cause in the tooltip.
.bar-delay {
  position: relative;
  flex-shrink: 0;
  padding: 0 4px;
  border-radius: var(--radius-sm);
  background: var(--danger-base);
  color: var(--neutral-0);
  font-size: var(--text-xxs);
  font-weight: 700;
  line-height: 13px;
}
.group-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-4);
  background: var(--neutral-50);
  border-bottom: 1px solid var(--neutral-100);
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--neutral-800);
}
.group-head-count { margin-left: auto; font-size: var(--text-xs); color: var(--neutral-500); font-weight: 500; }
.gantt-group-row { min-height: 0; }
.gantt-group-row .info-col { padding: 0; }
.gantt-group-row .group-head { border-bottom: none; }
.gantt-group-row .timeline-col { background: var(--neutral-50); }

// ───────────── view mode toggle + calendar mode (IST-65) ─────────────
.view-toggle {
  display: inline-flex;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  overflow: hidden;
  button {
    border: none;
    background: var(--neutral-0);
    color: var(--neutral-600);
    font-size: var(--text-sm);
    padding: 4px 10px;
    cursor: pointer;
    & + button { border-left: 1px solid var(--neutral-200); }
    &:hover { background: var(--neutral-50); }
    &.active { background: var(--primary-500); color: var(--neutral-0); }
  }
}
.cal-layout { flex-direction: row; overflow: hidden; }
.cal-list {
  width: $info-col-width;
  flex-shrink: 0;
  overflow-y: auto;
  border-right: 1px solid var(--neutral-100);
}
// Same arrangement as the timeline's header-info: title + sort on top, show chips below, left-aligned.
.cal-list-head {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  min-height: 70px; // the timeline header: month strip 22px + day row 48px
  padding: var(--space-2) var(--space-3) var(--space-2) var(--space-4);
  background: var(--neutral-25);
  border-bottom: 1px solid var(--neutral-100);
  color: var(--neutral-500);
}
.cal-list-row {
  position: static;
  width: auto;
  border-right: none;
  padding: var(--space-2) var(--space-4);
  border-bottom: 1px solid var(--neutral-50);
  &:hover { background: var(--neutral-25); }
  &.cal-list-row-active { background: var(--primary-50); }
}
.header-info {
  color: var(--neutral-500);
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  padding-left: var(--space-4);
  padding-right: var(--space-3);
  position: sticky;
}
.header-info-top { display: flex; align-items: center; gap: 4px; }
.header-info-show { display: flex; align-items: center; gap: 10px; }
.issue-top {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.issue-code { font-family: var(--font-mono); font-size: var(--text-xs); font-weight: 600; flex-shrink: 0; }
.issue-title {
  font-size: var(--text-sm);
  color: var(--neutral-900);
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.issue-clickable { cursor: pointer; &:hover .issue-title { color: var(--primary-500); } }
.issue-meta { display: flex; align-items: center; gap: 4px; font-size: var(--text-xs); color: var(--neutral-500); }
.assignee-link {
  cursor: pointer;
  color: var(--primary-500);
  transition: color .1s;
  &:hover { color: var(--primary-600); text-decoration: underline; }
}
.meta-sep { color: var(--neutral-300); }
.avatar-xs {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--text-xxxs);
  font-weight: 600;
  color: #fff;
  flex-shrink: 0;
}

// ───────────── right timeline ─────────────
.timeline-col { flex: none; }
// month label row (absolute position — pixel-aligned with day-cells)
.month-strip {
  position: relative;
  height: 22px;
  border-bottom: 1px solid var(--neutral-100);
  background: var(--neutral-25);
}
.month-strip-cell {
  position: absolute;
  top: 0;
  bottom: 0;
  box-sizing: border-box;
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-600);
  display: flex;
  align-items: center;
  padding: 0 6px;
  border-right: 1px solid var(--neutral-200);
  white-space: nowrap;
  overflow: hidden;
}
.day-headers { display: flex; }
.day-cell {
  flex: 0 0 $cell-width;
  width: $cell-width;
  height: 48px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  border-right: 1px solid var(--neutral-50);
  box-sizing: border-box;

  &.today {
    background: $today-bg-strong;
    box-shadow: inset 2px 0 0 $today-color;
    .day-num { color: var(--primary-600); font-weight: 700; }
    .day-name { color: var(--primary-500); }
  }
  &.weekend {
    background: $weekend-bg-strong;
    .day-num { color: var(--danger-base); opacity: .7; }
    .day-name { color: var(--danger-base); opacity: .5; }
  }
  &.month-start { box-shadow: inset 1px 0 0 var(--neutral-300); }
  &.month-start.today { box-shadow: inset 2px 0 0 $today-color; }
}
.day-num { font-size: var(--text-sm); font-weight: 600; color: var(--neutral-800); line-height: 1; }
.day-name { font-size: var(--text-xxs); color: var(--neutral-500); line-height: 1; }

.timeline-grid {
  position: relative;
  display: flex;
  min-height: $row-min-height;
}
.grid-line {
  flex: 0 0 $cell-width;
  width: $cell-width;
  border-right: 1px solid var(--neutral-50);
  box-sizing: border-box;

  &.today {
    background: $today-bg;
    box-shadow: inset 2px 0 0 $today-color;
  }
  &.weekend { background: $weekend-bg; }
  // Assignee leave (IST-65): hatched, denser for more time off. Extra work days drop the weekend tint.
  &.leave-off { background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--warning-base) 28%, transparent) 0 3px, transparent 3px 7px); }
  &.leave-half { background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--warning-base) 18%, transparent) 0 3px, transparent 3px 7px); }
  &.leave-quarter { background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--warning-base) 10%, transparent) 0 3px, transparent 3px 7px); }
  &.extra-work { background: none; }
  &.month-start { box-shadow: inset 1px 0 0 var(--neutral-200); }
  &.month-start.today { box-shadow: inset 2px 0 0 $today-color; }
}

// ───────────── issue bar ─────────────
.bar {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  height: 16px;
  border-radius: var(--radius-sm);
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 6px;
  color: #fff;
  font-size: var(--text-xs);
  font-weight: 500;
  overflow: hidden;
  white-space: nowrap;
  transition: filter .15s;
  cursor: pointer;
  &:hover { filter: brightness(1.1); }
}
.bar-draggable { cursor: grab; touch-action: none; user-select: none; }
.bar-dragging { cursor: grabbing; filter: brightness(1.1); z-index: 2; }
// Edge grips for changing only the start or end date.
.bar-saving {
  cursor: progress;
  &::after {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(90deg, transparent 0%, color-mix(in srgb, var(--neutral-0) 45%, transparent) 50%, transparent 100%);
    animation: bar-saving-wave 1s linear infinite;
  }
}
@keyframes bar-saving-wave {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(100%); }
}
.bar-handle {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 6px;
  cursor: ew-resize;
  &.bar-handle-start { left: 0; }
  &.bar-handle-end { right: 0; }
}
.bar-status { display: none; font-weight: 600; }
.bar-period { font-size: var(--text-xxs); opacity: .8; }

// ───────────── release row ─────────────
.gantt-row-release .info-col {
  background: linear-gradient(90deg, var(--primary-50), var(--neutral-0));
}
.release-icon { display: inline-flex; align-items: center; margin-right: 4px; color: var(--primary-600); }
.release-icon svg { width: 14px; height: 14px; }
.release-code-pill { font-weight: 700; }
.release-bar {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  height: 26px;
  border-radius: var(--radius-sm);
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  font-size: var(--text-xxs);
  font-weight: 700;
  cursor: pointer;
  box-shadow: 0 0 0 2px var(--neutral-0);
  &:hover { filter: brightness(1.1); }
}
.release-bar-label { padding: 0; }
.release-bar-stacked {
  transform: none;
  box-shadow: 0 0 0 1px var(--neutral-0);
  border-radius: 2px;
}
.gantt-row-release-head .issue-top { display: flex; align-items: center; gap: 2px; }
.rel-collapse-chev {
  display: inline-flex;
  align-items: center;
  margin-left: auto;
  color: var(--neutral-500);
  svg { transition: transform .15s; }
  &.collapsed svg { transform: rotate(-90deg); }
}

// ───────────── responsive ─────────────
@media (max-width: 768px) {
  .toolbar {
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
  }
  .toolbar-left {
    width: 100%;
    justify-content: center;
    gap: var(--space-2);
    flex-wrap: nowrap;
    align-items: center;
    .nav-btn { width: 32px; height: 32px; }
  }
  .toolbar-right { width: 100%; justify-content: center; }
  .tab-bar { overflow-x: auto; }
  .month-label { min-width: auto; font-size: var(--text-lg); line-height: 32px; }
  .btn-today { padding: 0 12px; font-size: var(--text-xs); height: 32px; line-height: 32px; }
  .field-assignee { max-width: 90px; font-size: var(--text-sm); height: 32px; padding: 0 8px; }

  // keep info column sticky-left on mobile (narrow width)
  .info-col { width: $info-col-width-sm; }
  .issue-title { font-size: var(--text-xs); }
  .issue-meta { white-space: nowrap; font-size: var(--text-xxs); justify-content: space-between; width: 100%; }
  .gantt-header, .gantt-row { min-width: max(100%, 600px); }
  .timeline-col { min-width: 450px; }
}
@media (max-width: 350px) {
  .month-label {
    display: flex;
    flex-direction: column;
    align-items: center;
    line-height: 1.2;
  }
  .ml-year { font-size: var(--text-sm); }
  .ml-month { font-size: var(--text-lg); }
}
.plugin-badge {
  display: inline-flex;
  align-items: center;
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--warning-light);
  color: var(--warning-dark);
  white-space: nowrap;
  flex-shrink: 0;
  margin-right: 6px;
  vertical-align: middle;
}
.title-tag-chip {
  display: inline-flex;
  align-items: center;
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--neutral-100);
  color: var(--neutral-600);
  white-space: nowrap;
  flex-shrink: 0;
  margin-right: 6px;
  max-width: 80px;
  overflow: hidden;
  text-overflow: ellipsis;
  vertical-align: middle;
  line-height: 1.6;
}
</style>
