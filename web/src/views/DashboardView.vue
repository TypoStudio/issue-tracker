<template>
  <div class="dashboard">
    <!-- skeleton: grey bars in card/panel positions while stats are loading -->
    <template v-if="!stats">
      <section class="stats-grid">
        <div v-for="i in 4" :key="`sk-stat-${i}`" class="stat-card sk-card">
          <Skeleton width="40%" height="28" />
          <Skeleton width="70%" height="12" />
        </div>
      </section>
      <section class="row-3">
        <article v-for="i in 3" :key="`sk-panel-${i}`" class="panel sk-panel">
          <div class="panel-header"><Skeleton width="40%" height="14" /></div>
          <div class="panel-body-pad" style="display:flex; flex-direction:column; gap: 12px;">
            <Skeleton v-for="r in 5" :key="r" width="100%" height="14" />
          </div>
        </article>
      </section>
    </template>
    <template v-else>
    <!-- Stats -->
    <section class="stats-grid">
      <div class="stat-card clickable" @click="openStatPopup('total')">
        <button class="refresh-btn stat-refresh-btn" :class="{ spinning: refreshing }" @click.stop="refresh" :title="t('common.refresh')">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('refresh')"></svg>
        </button>
        <strong class="stat-value">{{ totalIssues }}</strong>
        <span class="stat-label text-xs text-neutral-500">{{ t('views.dashboard.stat.total') }}</span>
      </div>
      <div class="stat-card clickable" @click="openStatPopup('createdThisWeek')">
        <strong class="stat-value">{{ createdThisWeek }}</strong>
        <span class="stat-label text-xs text-neutral-500">{{ t('views.dashboard.stat.createdThisWeek') }}</span>
      </div>
      <div class="stat-card clickable" :class="{ danger: dueSoon > 0 }" @click="openStatPopup('dueSoon')">
        <strong class="stat-value">{{ dueSoon }}</strong>
        <span class="stat-label text-xs text-neutral-500">{{ t('views.dashboard.stat.dueSoon') }}</span>
      </div>
      <div class="stat-card clickable" :class="{ danger: overdue > 0 }" @click="openStatPopup('overdue')">
        <strong class="stat-value">{{ overdue }}</strong>
        <span class="stat-label text-xs text-neutral-500">{{ t('views.dashboard.stat.overdue') }}</span>
      </div>
      <div class="stat-card clickable" :class="{ warn: unassigned > 0 }" @click="openStatPopup('unassigned')">
        <strong class="stat-value">{{ unassigned }}</strong>
        <span class="stat-label text-xs text-neutral-500">{{ t('views.dashboard.stat.unassigned') }}</span>
      </div>
      <div class="stat-card clickable" @click="openStatPopup('releases')">
        <strong class="stat-value">{{ plannedReleases.length }}</strong>
        <span class="stat-label text-xs text-neutral-500">{{ t('views.dashboard.stat.releases') }}</span>
      </div>
    </section>

    <!-- Row 1: due soon + priority + project status -->
    <section class="row-3">
      <!-- due soon -->
      <article class="panel">
        <div class="panel-header panel-header-split">
          <h2 class="panel-title">
            <svg class="panel-title-icon w-[14px] h-[14px] text-neutral-500 shrink-0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('clock')"></svg>
            {{ t('views.dashboard.panel.dueSoon') }} <span class="help-icon" :title="t('views.dashboard.panel.dueSoonHint')">?</span>
          </h2>
          <span class="header-count font-display text-sm font-semibold text-neutral-950">{{ t('views.dashboard.count.items', { n: dueSoonRows.length }) }}</span>
        </div>
        <div class="panel-body-scroll">
          <div v-if="!dueSoonRows.length" class="ui-empty empty-small">{{ t('views.dashboard.panel.noDueSoon') }}</div>
          <button v-for="issue in dueSoonRows" :key="`${issue.orgId || ''}:${issue.id}`" class="table-row" type="button" @click="openDueSoon(issue)">
            <div class="table-left">
              <div class="table-title">{{ issue.title }}</div>
              <div v-if="myDueSoon" class="table-meta">{{ issue.code }} · {{ issue.orgName }} · {{ issue.projectName }}</div>
              <div v-else class="table-meta">{{ issue.code }} · {{ issueStore.getProjectName(issue.projectId) }} · {{ issueStore.getAssigneeName(issue.assigneeId) }}</div>
            </div>
            <span class="pill pill-sm" :class="statusToneMap[issue.status]">{{ statusLabelMap[issue.status] || issue.statusLabel || issue.status }}</span>
            <span class="table-due" :class="{ 'table-due-overdue': getRemainingDays(issue.endDate) < 0 }">{{ t('views.dashboard.due.label', { value: getDueText(issue.endDate) }) }}</span>
          </button>
        </div>
      </article>

      <!-- open issues by priority -->
      <article class="panel">
        <div class="panel-header"><h2 class="panel-title">
          <svg class="panel-title-icon w-[14px] h-[14px] text-neutral-500 shrink-0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('alert')"></svg>
          {{ t('views.dashboard.panel.priorityOpen') }}
        </h2></div>
        <div class="panel-body-pad">
          <div v-for="p in priorityBreakdown" :key="p.key" class="prio-row clickable" @click="openPriorityPopup(p.key, p.label)">
            <span class="prio-label" :class="p.tone">
              <span class="prio-icon" v-html="priorityIcon(p.key)"></span>
              {{ p.label }}
            </span>
            <div class="prio-bar-bg">
              <div class="prio-bar-fill" :class="p.tone" :style="{ width: totalOpen ? (p.count / totalOpen * 100) + '%' : '0%' }"></div>
            </div>
            <span class="prio-count">{{ p.count }}</span>
          </div>
        </div>
      </article>

      <!-- status by project -->
      <article class="panel">
        <div class="panel-header">
          <h2 class="panel-title">
            <svg class="panel-title-icon w-[14px] h-[14px] text-neutral-500 shrink-0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('layout-grid')"></svg>
            {{ t('views.dashboard.panel.projectStatus') }}
          </h2>
          <div class="proj-toggles">
            <label class="proj-toggle-btn" :class="{ off: !showDone }" @click="showDone = !showDone">
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="statusCatIcon('done')"></svg>{{ t('status.done') }}
            </label>
          </div>
        </div>
        <div class="panel-body-pad">
          <div v-if="!projectStats.length" class="ui-empty empty-small">{{ t('views.dashboard.panel.noProjectStatus') }}</div>
          <div v-for="p in projectStats" :key="p.id" class="proj-row">
            <div class="proj-top">
              <span class="proj-dot" :style="{ background: p.color }"></span>
              <span class="proj-name proj-name-link" @click="issueStore.readOnly || router.push({ path: '/issues', query: { project: p.id } })">{{ p.name }}</span>
              <span class="proj-total font-mono text-xs text-neutral-500">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="navIcon('issues')"></svg>
                {{ p.total }}
              </span>
              <span
                v-if="!issueStore.readOnly && p.docCount > 0"
                class="proj-docs"
                :title="t('views.dashboard.panel.docCount', { n: p.docCount })"
                @click="openProjectDocs(p.id)"
              >
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="navIcon('docs')"></svg>
                {{ p.docCount }}
              </span>
            </div>
            <div class="proj-bar">
              <div v-for="s in p.statuses" :key="s.key" class="proj-seg" :style="{ flex: s.count, background: statusHexMap[s.key] || '#8490a5' }" :title="`${statusLabelMap[s.key]}: ${s.count}`"></div>
            </div>
            <div class="proj-labels">
              <span v-for="s in p.statuses" :key="s.key" class="proj-stat-chip proj-stat-chip-link" @click="openProjectStatusPopup(p, s.key)">
                <span class="proj-stat-dot" :style="{ background: statusHexMap[s.key] || '#8490a5' }"></span>
                {{ statusLabelMap[s.key] }} <strong>{{ s.count }}</strong>
              </span>
            </div>
          </div>
        </div>
      </article>
      <!-- team workload + upcoming releases + recent activity (merged into same grid) -->
      <!-- team workload -->
      <article class="panel">
        <div class="panel-header panel-header-split">
          <h2 class="panel-title">
            <svg class="panel-title-icon w-[14px] h-[14px] text-neutral-500 shrink-0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('team')"></svg>
            {{ t('views.dashboard.panel.teamWorkload') }}
          </h2>
          <span v-if="!issueStore.readOnly" class="header-right text-xs text-neutral-500">{{ t('views.dashboard.panel.todayActive') }} <strong class="header-count font-display text-sm font-semibold text-neutral-950">{{ totalInProgress }}</strong></span>
        </div>
        <PublicLockNotice v-if="issueStore.readOnly" />
        <div v-else class="panel-body-scroll">
          <div v-if="!workloadGroups.length" class="ui-empty empty-small">{{ t('views.dashboard.panel.noWorkload') }}</div>
          <div v-for="group in workloadGroups" :key="group.teamId" class="team-group" :class="{ expanded: isTeamExpanded(group.teamId) }">
            <button type="button" class="team-group-head" @click="toggleTeamGroup(group.teamId)">
              <svg class="team-chev" :class="{ open: isTeamExpanded(group.teamId) }" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-right')"></svg>
              <span class="team-group-name">{{ group.teamName }}</span>
              <span class="team-group-count">{{ t('views.dashboard.count.members', { n: group.members.length }) }}</span>
              <span class="team-group-badges">
                <span class="mbadge"><span class="mbadge-num">{{ group.total }}</span> {{ t('views.dashboard.member.assigned') }}</span>
                <span class="mbadge active"><span class="mbadge-num">{{ group.inProgress }}</span> {{ t('views.dashboard.member.inProgress') }}</span>
              </span>
            </button>
            <template v-if="isTeamExpanded(group.teamId)">
            <div v-for="member in group.members" :key="member.id" class="member-row">
              <div class="member-top">
                <UserAvatar :id="member.id" :name="member.name" :color="member.color" :team-id="member.teamId" :size="22" />
                <strong class="member-name clickable-name" @click.stop="issueStore.readOnly || router.push({ name: 'profile', params: { id: member.id } })">{{ member.name }}</strong>
                <div class="member-badges">
                  <span class="mbadge"><span class="mbadge-num">{{ member.total }}</span> {{ t('views.dashboard.member.assigned') }}</span>
                  <span class="mbadge active"><span class="mbadge-num">{{ member.inProgress.length }}</span> {{ t('views.dashboard.member.inProgress') }}</span>
                </div>
              </div>
              <div v-if="member.inProgress.length" class="active-list">
                <div v-for="issue in member.inProgress.slice(0, 3)" :key="issue.id" class="active-item" @click="openIssue(issue)">
                  <span class="active-code font-mono text-xxs text-neutral-500 w-12 shrink-0">{{ issue.code }}</span>
                  <span class="active-proj" :style="{ background: issueStore.getProjectById(issue.projectId)?.color + '16', color: issueStore.getProjectById(issue.projectId)?.color, borderColor: issueStore.getProjectById(issue.projectId)?.color + '30' }">{{ issueStore.getProjectName(issue.projectId) }}</span>
                  <span class="active-title">{{ issue.title }}</span>
                  <span class="active-due text-xxs text-neutral-500 shrink-0">{{ t('views.dashboard.due.label', { value: formatShortDate(issue.endDate) }) }}</span>
                </div>
                <div v-if="member.inProgress.length > 3" class="active-more text-xxs text-neutral-500 pl-12">{{ t('views.dashboard.count.andMore', { n: member.inProgress.length - 3 }) }}</div>
              </div>
              <div v-else class="active-empty text-xxs text-neutral-500 pl-[30px]">{{ t('views.dashboard.member.noActiveWork') }}</div>
            </div>
            </template>
          </div>
        </div>
      </article>

      <!-- upcoming releases -->
      <article class="panel">
        <div class="panel-header"><h2 class="panel-title">
          <svg class="panel-title-icon w-[14px] h-[14px] text-neutral-500 shrink-0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('release')"></svg>
          {{ t('views.dashboard.panel.upcomingReleases') }}
        </h2></div>
        <div class="panel-body-pad">
          <div v-if="upcomingReleases.length === 0" class="ui-empty empty-small">{{ t('views.dashboard.panel.noUpcomingReleases') }}</div>
          <div v-for="r in upcomingReleases" :key="r.id" class="release-row clickable" @click="openReleasePopup(r.id)">
            <div class="release-top">
              <span class="release-code font-mono text-xs text-primary font-semibold">{{ releaseDisplayCode(r) }}</span>
              <span class="release-name text-sm text-neutral-900 font-medium">{{ r.title }}</span>
            </div>
            <div class="release-bottom">
              <span class="release-proj font-semibold" :style="{ color: issueStore.getProjectById(r.projectId)?.color }">{{ issueStore.getProjectName(r.projectId) }}</span>
              <span class="release-date text-neutral-500">{{ formatShortDate(r.scheduledDate) }}</span>
              <span class="release-issues text-neutral-500 ml-auto">{{ t('views.dashboard.count.linked', { n: stats?.byReleaseCount?.[r.id] ?? 0 }) }}</span>
            </div>
          </div>
        </div>
      </article>

      <!-- recent activity -->
      <article class="panel">
        <div class="panel-header"><h2 class="panel-title">
          <svg class="panel-title-icon w-[14px] h-[14px] text-neutral-500 shrink-0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('activity')"></svg>
          {{ t('views.dashboard.panel.recentActivity') }}
        </h2></div>
        <PublicLockNotice v-if="issueStore.readOnly" />
        <div v-else class="panel-body-scroll">
          <div v-if="recentActivities.length === 0" class="ui-empty empty-small">{{ t('views.dashboard.panel.noRecentActivity') }}</div>
          <div v-for="(act, i) in recentActivities" :key="i" class="act-row" @click="openIssueByCode(act.issueCode)">
            <div class="act-icon" :class="act.type">
              <svg v-if="act.type === 'created'" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="10" height="10" v-html="actionIcon('plus')"></svg>
              <svg v-else-if="act.type === 'status_changed'" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="10" height="10" v-html="actionIcon('history')"></svg>
              <svg v-else fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="10" height="10" v-html="actionIcon('edit')"></svg>
            </div>
            <div class="act-content">
              <span class="act-code font-mono text-xxs text-neutral-500 shrink-0">{{ act.issueCode }}</span>
              <span class="act-desc">{{ act.desc }}</span>
              <span class="act-time text-xxs text-neutral-500 shrink-0">{{ formatRelative(act.time) }}</span>
            </div>
          </div>
        </div>
      </article>
    </section>

    <!-- unified popup -->
    <div v-if="listPopup" class="modal-overlay popup-overlay" @click.self="closeListPopup">
      <div class="popup-card popup-wide">
        <div class="popup-header" v-drag-handle>
          <h3 class="popup-title">{{ listPopup.title }} <span class="popup-count font-mono text-xs font-semibold text-neutral-500 bg-neutral-50 px-2 py-px rounded-full">{{ listTotalCount }}</span></h3>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="closeListPopup">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
          </button>
        </div>
        <div v-if="listPopup.release" class="popup-release-meta">
          <span class="popup-release-proj" :style="{ color: issueStore.getProjectById(listPopup.release.projectId)?.color }">{{ issueStore.getProjectName(listPopup.release.projectId) }}</span>
          <span class="popup-release-date">{{ formatShortDate(listPopup.release.scheduledDate) }}</span>
          <span class="popup-release-status" :class="listPopup.release.status">{{ listPopup.release.status === 'planned' ? t('views.dashboard.popup.releaseStatus.planned') : t('views.dashboard.popup.releaseStatus.released') }}</span>
        </div>
        <div class="popup-body">
          <LoadingInline v-if="listPopup.loading" block :label="t('views.dashboard.popup.loading')" />
          <div v-else-if="!listTotalCount" class="ui-empty popup-empty">{{ t('views.dashboard.popup.empty') }}</div>
          <!-- desktop header -->
          <div v-if="listTotalCount" class="popup-list-head desktop-popup-row">
            <span class="popup-issue-code popup-head-cell">{{ t('views.dashboard.popup.code') }}</span>
            <span class="popup-head-cell">{{ t('views.dashboard.popup.priority') }}</span>
            <span class="popup-issue-title popup-head-cell">{{ t('views.dashboard.popup.title') }}</span>
            <span class="popup-head-cell popup-head-status">{{ t('views.dashboard.popup.status') }}</span>
            <span class="popup-issue-assignee popup-head-cell">{{ t('views.dashboard.popup.assignee') }}</span>
            <span class="popup-issue-sub popup-head-cell">{{ t('views.dashboard.popup.sub') }}</span>
            <span class="popup-issue-date popup-head-cell">{{ t('views.dashboard.popup.dueDate') }}</span>
          </div>
          <!-- desktop -->
          <div v-for="issue in listPaged" :key="issue.id" class="popup-issue-row desktop-popup-row" @click="openIssue(issue)">
            <span class="popup-issue-code">{{ issue.code }}</span>
            <span class="pill pill-sm prio-pill" :class="priorityToneMap[issue.priority]"><span class="prio-icon" v-html="priorityIcon(issue.priority)"></span>{{ priorityLabelMap[issue.priority] }}</span>
            <span class="popup-issue-title">{{ issue.title }}</span>
            <span class="pill" :class="statusToneMap[issue.status]"><svg class="pill-cat-icon" viewBox="0 0 24 24" :style="{ color: statusHexMap[issue.status] || '' }" v-html="statusCatIcon(issue.status)"></svg>{{ statusLabelMap[issue.status] }}</span>
            <span class="popup-issue-assignee popup-assignee-link" @click.stop="closeListPopup(); issueStore.readOnly || router.push({ name: 'profile', params: { id: issue.assigneeId } })">
              <span class="avatar-xs" :style="{ background: issueStore.getAssigneeColor(issue.assigneeId), boxShadow: issueStore.getAssigneeTeamColor(issue.assigneeId) ? `0 0 0 2px ${issueStore.getAssigneeTeamColor(issue.assigneeId)}` : 'none' }">{{ issueStore.getAssigneeName(issue.assigneeId).charAt(0) }}</span>
              <span>{{ issueStore.getAssigneeName(issue.assigneeId) }}</span>
            </span>
            <span class="popup-issue-sub">{{ t('views.dashboard.count.items', { n: issueStore.getSubIssueCount(issue.id) }) }}</span>
            <span class="popup-issue-date">{{ formatShortDate(issue.endDate) }}</span>
          </div>
          <!-- mobile -->
          <div v-for="issue in listPaged" :key="'m-' + issue.id" class="popup-mobile-row" @click="openIssue(issue)">
            <div class="popup-mobile-top">
              <span class="popup-issue-code">{{ issue.code }}</span>
              <span class="pill pill-sm prio-pill" :class="priorityToneMap[issue.priority]"><span class="prio-icon" v-html="priorityIcon(issue.priority)"></span>{{ priorityLabelMap[issue.priority] }}</span>
              <span class="popup-issue-title">{{ issue.title }}</span>
              <span class="pill" :class="statusToneMap[issue.status]"><svg class="pill-cat-icon" viewBox="0 0 24 24" :style="{ color: statusHexMap[issue.status] || '' }" v-html="statusCatIcon(issue.status)"></svg>{{ statusLabelMap[issue.status] }}</span>
            </div>
            <div class="popup-mobile-bottom">
              <span class="popup-issue-assignee popup-assignee-link" @click.stop="closeListPopup(); issueStore.readOnly || router.push({ name: 'profile', params: { id: issue.assigneeId } })">
                <UserAvatar :id="issue.assigneeId" :size="20" />
                <span>{{ issueStore.getAssigneeName(issue.assigneeId) }}</span>
              </span>
              <span class="popup-issue-sub">{{ t('views.dashboard.count.subItems', { n: issueStore.getSubIssueCount(issue.id) }) }}</span>
              <span class="popup-issue-date">{{ formatShortDate(issue.endDate) }}</span>
            </div>
          </div>
          <!-- paging -->
          <div v-if="listTotalPages > 1" class="popup-pager">
            <button :disabled="listPage <= 1" @click="goListPage(listPage - 1)">&lsaquo; {{ t('common.prev') }}</button>
            <span>{{ listPage }} / {{ listTotalPages }}</span>
            <button :disabled="listPage >= listTotalPages" @click="goListPage(listPage + 1)">{{ t('common.next') }} &rsaquo;</button>
          </div>
        </div>
      </div>
    </div>
    </template>

    <IssueDetailModal v-if="selectedIssue" :issue="selectedIssue" @close="selectedIssue = null" @switch-issue="(i) => selectedIssue = i" @filter-tag="(tag) => router.push(issueStore.readOnly ? { path: issueStore.publicBasePath, query: { tag } } : { path: '/issues', query: { tag } })" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch, onMounted, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import IssueDetailModal from '@/components/IssueDetailModal.vue'
import { useOpenIssue } from '@/composables/useOpenIssue'
import LoadingInline from '@/components/LoadingInline.vue'
import Skeleton from '@/components/Skeleton.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import PublicLockNotice from '@/components/PublicLockNotice.vue'
import { useIssueStore } from '@/stores/issueStore'
import { useOrgStore } from '@/stores/orgStore'
import { useDocStore } from '@/stores/docStore'
import { get } from '@/api/client'
import { formatShortDate, getDueText, getRemainingDays, statusLabelMap, statusToneMap, priorityLabelMap, priorityToneMap, statusHexMap, priorityIcon, getStatusCategory, statusCatIcon } from '@/utils/issue'
import { navIcon, actionIcon } from '@/utils/uiIcons'
import type { Issue } from '@/types/issue'
import { compareText } from '@/i18n/format'

const { t } = useI18n()
const issueStore = useIssueStore()
const orgStore = useOrgStore()
const docStore = useDocStore()
const router = useRouter()
const releaseDisplayCode = (release: any) => {
  const prefix = issueStore.getProjectById(release.projectId)?.prefix
  return prefix ? `${prefix}/${release.code}` : release.code
}
const selectedIssue = ref<Issue | null>(null)
// Page view mode navigates to the dedicated page; otherwise the usual modal.
const openIssue = useOpenIssue((i) => { selectedIssue.value = i })
const todayStr = new Date().toISOString().slice(0, 10)

// dashboard uses API aggregates only. initial load and refresh via loadDashboardStats.
const stats = computed(() => issueStore.dashboardStats)
onMounted(() => { issueStore.loadDashboardStats().catch(err => console.error('dashboard stats load failed:', err)) })
// Per-project document counts for the project-status panel — the same /documents/stats the docs
// sidebar uses, so it is usually a cache-warm call.
onMounted(() => { docStore.loadSpaceCounts({ silent: true }).catch(() => {}) })
const openProjectDocs = (projectId: string) => {
  if (issueStore.readOnly) return
  router.push({ path: orgStore.activeSlug ? `/${orgStore.activeSlug}/docs/${projectId}` : `/docs/${projectId}` })
}
const refreshing = ref(false)
const refresh = async () => {
  if (refreshing.value) return
  refreshing.value = true
  try { await Promise.all([issueStore.loadDashboardStats({ force: true }), loadMyDueSoon()]) } catch (e) { console.error(e) }
  setTimeout(() => { refreshing.value = false }, 500)
}
watch(() => issueStore.issueMutationCount, () => { issueStore.loadDashboardStats({ force: true }).catch(() => {}) })
watch(() => issueStore.selectedTeamId, () => { issueStore.loadDashboardStats().catch(() => {}) })

// ── Totals ──
// sidebar "all" (master + projectScope=all) takes priority over the dashboard team selector and shows all teams
// dashboard-only — if selectedTeamId is set, filter to that team; otherwise show all.
const isAllTeams = computed(() => !issueStore.selectedTeamId)
const visibleProjectsRef = computed(() => isAllTeams.value ? issueStore.projects : issueStore.teamProjects)
const visibleProjectIdSet = computed(() => new Set(visibleProjectsRef.value.map(p => p.id)))

// backend already filters stats by the selected team, so totals can be used as-is
const totalIssues = computed(() => stats.value?.totals.total ?? 0)
const urgentIssues = computed<Issue[]>(() => (stats.value?.urgent || []) as Issue[])

// ── Due-soon panel (IST-112): my issues across every org I belong to ──
// The active-org `urgent` list stays for the read-only public dashboard and the stat-card popup.
type MyDueSoonIssue = Issue & { orgId: string; orgName: string; orgSlug: string; projectName: string; statusLabel?: string }
const myDueSoon = ref<MyDueSoonIssue[] | null>(null)
const loadMyDueSoon = async () => {
  if (issueStore.readOnly) return
  try { myDueSoon.value = await get<MyDueSoonIssue[]>('/manage/stats/my-due-soon') } catch (e) { console.error('my due-soon load failed:', e) }
}
onMounted(loadMyDueSoon)
watch(() => issueStore.issueMutationCount, loadMyDueSoon)
const dueSoonRows = computed<Array<Partial<MyDueSoonIssue> & Issue>>(() => myDueSoon.value ?? urgentIssues.value)
// An issue in another org: switch to that org first, then open it through the slug-ful shorthand route.
const openDueSoon = (issue: Partial<MyDueSoonIssue> & Issue) => {
  if (!issue.orgId || issue.orgId === orgStore.activeOrgId || !issue.orgSlug) { openIssue(issue); return }
  orgStore.setActiveOrgId(issue.orgId)
  router.push(`/${issue.orgSlug}/issue/${issue.code}`)
}
const dueSoon = computed(() => stats.value?.totals.dueSoon ?? 0)
const createdThisWeek = computed(() => stats.value?.totals.createdThisWeek ?? 0)
const overdue = computed(() => stats.value?.totals.overdue ?? 0)
const unassigned = computed(() => stats.value?.totals.unassigned ?? 0)

// ── team workload (grouped by team) ──
const visibleAssignees = computed(() => {
  const base = isAllTeams.value ? issueStore.assignees.filter(a => a.active !== false) : issueStore.teamAssignees
  // A non-master user with no team sees only themselves in the team workload, rather than everyone.
  const me = issueStore.currentAssignee
  if (!issueStore.isMasterUser && me && !me.teamId) {
    return base.filter(a => a.id === me.id)
  }
  return base
})
const workload = computed(() => {
  const by = stats.value?.byAssignee || {}
  return visibleAssignees.value.map(a => {
    const entry = by[a.id] || { total: 0, inProgress: [] as any[] }
    return { ...a, total: entry.total, inProgress: (entry.inProgress || []) as Issue[] }
  })
})
const totalInProgress = computed(() => workload.value.reduce((s, m) => s + m.inProgress.length, 0))

const expandedTeams = ref<Record<string, boolean>>({})
const toggleTeamGroup = (teamId: string) => { expandedTeams.value[teamId] = !expandedTeams.value[teamId] }
// auto-expand when there is only one team group (regardless of user toggle)
const isTeamExpanded = (teamId: string) => workloadGroups.value.length <= 1 || !!expandedTeams.value[teamId]

// expand own team by default
watch(() => issueStore.currentAssignee?.teamId, (tid) => {
  if (tid && expandedTeams.value[tid] === undefined) expandedTeams.value[tid] = true
}, { immediate: true })
// force-expand the selected team when the dashboard team selector changes (even if previously collapsed by the user)
watch(() => issueStore.selectedTeamId, (tid) => {
  if (tid) expandedTeams.value[tid] = true
}, { immediate: true })
const workloadGroups = computed(() => {
  const myTeamId = issueStore.currentAssignee?.teamId || ''
  const myProjIds = new Set(issueStore.currentAssignee?.projectIds || [])
  const tier = (m: any) => {
    if (myProjIds.size && (m.projectIds || []).some((pid: string) => myProjIds.has(pid))) return 0
    if (myTeamId && m.teamId === myTeamId) return 1
    return 2
  }
  const byTeam = new Map<string, { teamId: string; teamName: string; members: any[]; total: number; inProgress: number }>()
  for (const m of workload.value) {
    const teamId = m.teamId || ''
    const teamName = teamId ? (issueStore.getTeamName(teamId) || '') : t('views.dashboard.teamNone')
    if (!byTeam.has(teamId)) byTeam.set(teamId, { teamId, teamName, members: [], total: 0, inProgress: 0 })
    const g = byTeam.get(teamId)!
    g.members.push(m)
    g.total += m.total
    g.inProgress += m.inProgress.length
  }
  return [...byTeam.values()]
    .map(g => ({ ...g, members: g.members.sort((a, b) => {
      const t = tier(a) - tier(b)
      if (t !== 0) return t
      return compareText(a.name || '', b.name || '')
    }) }))
    .sort((a, b) => {
      const aMine = myTeamId && a.teamId === myTeamId ? 0 : 1
      const bMine = myTeamId && b.teamId === myTeamId ? 0 : 1
      if (aMine !== bMine) return aMine - bMine
      return compareText(a.teamName, b.teamName)
    })
})

// auto-expand when only one workload group is loaded
watch(() => workloadGroups.value.map(g => g.teamId).join('|'), () => {
  if (workloadGroups.value.length === 1) {
    const only = workloadGroups.value[0]
    if (only) expandedTeams.value[only.teamId] = true
  }
}, { immediate: true })

// ── status by project ──
const showDone = ref(false)
const projectStats = computed(() => {
  const by = stats.value?.byProjectStatus || {}
  return visibleProjectsRef.value.map(p => {
    const statusMap = by[p.id] || {}
    const entries = issueStore.statusOptions
      .filter(s => getStatusCategory(s) !== 'done' || showDone.value)
      .map(s => ({ key: s, count: statusMap[s] || 0 }))
      .filter(s => s.count > 0)
    const total = entries.reduce((sum, e) => sum + e.count, 0)
    return { ...p, total, statuses: entries, docCount: docStore.spaceCounts[p.id] ?? 0 }
  })
})

// ── upcoming releases ──
const plannedReleases = computed(() => {
  const source = isAllTeams.value ? issueStore.releases : issueStore.teamReleases
  return source
    .filter(r => r.status === 'planned' && (isAllTeams.value || visibleProjectIdSet.value.has(r.projectId)))
    .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate))
})
const upcomingReleases = computed(() => plannedReleases.value.slice(0, 4))

// ── open issues by priority ──
const priorityBreakdown = computed(() => {
  const totalsBy = stats.value?.byPriority || {}
  return (['urgent', 'critical', 'high', 'medium', 'low'] as const).map(p => ({
    key: p, label: priorityLabelMap[p], tone: priorityToneMap[p], count: totalsBy[p] ?? 0,
  }))
})
const totalOpen = computed(() => priorityBreakdown.value.reduce((s, p) => s + p.count, 0))

// ── recent (based on stats.recent) ──
const recentActivities = computed(() => (stats.value?.recent || [])
  .filter((i: any) => isAllTeams.value || visibleProjectIdSet.value.has(i.projectId))
  .map((i: any) => ({
    issueCode: i.code,
    issueTitle: i.title,
    desc: t('views.dashboard.activity.issueCreated'),
    time: i.createdAt,
    type: 'created',
  })))

// ── unified popup (server paging + client paging combined) ──
const listPopup = ref<{ title: string; issues: Issue[]; release?: any; loading?: boolean; params?: Record<string, any>; total?: number; totalPages?: number } | null>(null)
const listPage = ref(1)
const LIST_PER = 15
const listPaged = computed(() => {
  if (!listPopup.value) return []
  if (listPopup.value.params) return listPopup.value.issues
  return listPopup.value.issues.slice((listPage.value - 1) * LIST_PER, listPage.value * LIST_PER)
})
const listTotalPages = computed(() => {
  if (!listPopup.value) return 1
  if (listPopup.value.params) return listPopup.value.totalPages || 1
  return Math.max(1, Math.ceil(listPopup.value.issues.length / LIST_PER))
})
const listTotalCount = computed(() => {
  if (!listPopup.value) return 0
  if (listPopup.value.params) return listPopup.value.total || 0
  return listPopup.value.issues.length
})

const loadListPage = async (page: number) => {
  if (!listPopup.value || !listPopup.value.params) return
  listPopup.value.loading = true
  try {
    const res = await issueStore.searchIssuesPaged({ ...listPopup.value.params, page, pageSize: LIST_PER })
    if (!listPopup.value) return
    listPopup.value.issues = res.items as Issue[]
    listPopup.value.total = res.total
    listPopup.value.totalPages = res.totalPages
    listPage.value = res.page
  } finally {
    if (listPopup.value) listPopup.value.loading = false
  }
}
const goListPage = (p: number) => {
  if (listPopup.value?.params) loadListPage(p)
  else listPage.value = p
}

const openListPopup = (title: string, issues: Issue[], release?: any) => {
  listPopup.value = { title, issues, release }
  listPage.value = 1
}
const closeListPopup = () => { listPopup.value = null }

// fetch multiple server pages, up to maxPages
const fetchSearchAll = async (params: Record<string, string | number | undefined>, maxPages = 5, pageSize = 200): Promise<Issue[]> => {
  const out: Issue[] = []
  for (let p = 1; p <= maxPages; p++) {
    const res = await issueStore.searchIssuesPaged({ ...params, page: p, pageSize })
    out.push(...(res.items as Issue[]))
    if (p >= res.totalPages) break
  }
  return out
}

// close popup on back navigation
const hasModal = computed(() => !!selectedIssue.value || !!listPopup.value)
watch(hasModal, (val, old) => {
  if (val && !old) history.pushState({ modal: true }, '')
})
const onPopState = () => {
  if (listPopup.value) { listPopup.value = null }
  else if (selectedIssue.value) { selectedIssue.value = null }
}
const onKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape') {
    e.stopPropagation()
    if (listPopup.value) listPopup.value = null
    else if (selectedIssue.value) selectedIssue.value = null
  }
}
onMounted(() => { window.addEventListener('popstate', onPopState); window.addEventListener('keydown', onKeydown) })
onUnmounted(() => { window.removeEventListener('popstate', onPopState); window.removeEventListener('keydown', onKeydown) })

// stat card click
const openStatPopup = async (key: string) => {
  if (key === 'dueSoon') {
    openListPopup(t('views.dashboard.panel.dueSoon'), urgentIssues.value)
    return
  }
  if (key === 'releases') {
    router.push({ path: '/releases' })
    return
  }
  if (key === 'createdThisWeek') { router.push({ path: '/issues', query: { createdThisWeek: '1' } }); return }
  if (key === 'overdue') { router.push({ path: '/issues', query: { overdue: '1' } }); return }
  if (key === 'unassigned') { router.push({ path: '/issues', query: { unassigned: '1' } }); return }
  // total → full issue list page
  router.push({ path: '/issues' })
}

// priority click — server paging
const openPriorityPopup = async (priority: string, label: string) => {
  const statusKeys = issueStore.statusOptions.filter(s => getStatusCategory(s) !== 'done').join(',') || undefined
  listPopup.value = { title: t('views.dashboard.popup.openIssuesByPriority', { label }), issues: [], loading: true, params: { priority, status: statusKeys } }
  listPage.value = 1
  await loadListPage(1)
}

// project status click — server paging
const openProjectStatusPopup = async (project: any, statusKey: string) => {
  listPopup.value = { title: `${project.name} · ${statusLabelMap[statusKey]}`, issues: [], loading: true, params: { projectId: project.id, status: statusKey } }
  listPage.value = 1
  await loadListPage(1)
}

// release click — server paging
const openReleasePopup = async (releaseId: string) => {
  const release = issueStore.teamReleases.find(r => r.id === releaseId)
  if (!release) return
  listPopup.value = { title: `${releaseDisplayCode(release)} ${release.title}`, issues: [], release, loading: true, params: { releaseId } }
  listPage.value = 1
  await loadListPage(1)
}

const openIssueByCode = async (code: string) => {
  if (!code) return
  try {
    const issue = await get<any>(`/issues/${encodeURIComponent(code)}`)
    selectedIssue.value = issue
  } catch (e) { console.error('issue lookup failed', e) }
}

const formatRelative = (ts: string) => {
  const diff = Math.floor((Date.now() - new Date(ts).getTime()) / 1000)
  if (diff < 60) return t('time.justNow')
  if (diff < 3600) return t('time.minutesAgo', { n: Math.floor(diff / 60) })
  if (diff < 86400) return t('time.hoursAgo', { n: Math.floor(diff / 3600) })
  if (diff < 604800) return t('time.daysAgo', { n: Math.floor(diff / 86400) })
  return formatShortDate(ts)
}
</script>

<style scoped lang="scss">
.dashboard {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  height: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  container-type: inline-size;
}

// ── Stats ──
.stats-grid {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: var(--space-3);
  flex-shrink: 0;
  @media (max-width: 800px) { grid-template-columns: repeat(3, 1fr); }
  @media (max-width: 480px) { grid-template-columns: repeat(2, 1fr); }
}

.stat-card {
  position: relative;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  padding: var(--space-4);
  box-shadow: var(--shadow-xs);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  transition: border-color .15s;

  &.clickable {
    cursor: pointer;
    &:hover { border-color: var(--primary-400); }
  }
  &.warn {
    border-color: var(--warning-base);
    background: var(--warning-light);
    .stat-value { color: var(--warning-dark); }
  }
  &.danger {
    border-color: var(--danger-base);
    background: var(--danger-light);
    .stat-value { color: var(--danger-dark); }
  }
}

.stat-refresh-btn {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 26px;
  height: 26px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.stat-value { font-family: var(--font-mono); font-size: var(--text-xl); font-weight: 700; color: var(--neutral-950); line-height: 1; }
.stat-progress { display: flex; flex-direction: column; gap: var(--space-2); }
.stat-bar {
  height: 6px;
  background: var(--neutral-100);
  border-radius: var(--radius-full);
  overflow: hidden;
}
.stat-bar-fill { height: 100%; background: var(--success-base); border-radius: var(--radius-full); }

// ── Panel grid ──
.row-3 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-4);
  min-width: 0;
  @container (max-width: 540px) { grid-template-columns: 1fr; }
  @container (min-width: 800px) { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}

/* The shared .panel (main.scss) plus only the dashboard's own differences (container queries). */
.panel {
  min-width: 0;
  container-type: inline-size;
}

.panel-header {
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--neutral-50);
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  &.panel-header-split { justify-content: space-between; }
}

.panel-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-sm);
  font-family: var(--font-display);
  font-weight: 600;
  color: var(--neutral-950);
  margin: 0;
}
.help-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--neutral-100);
  color: var(--neutral-500);
  font-size: var(--text-xxs);
  font-weight: 700;
  font-family: var(--font-body);
  cursor: help;
  vertical-align: middle;
  margin-left: 4px;
}

.proj-toggles { display: flex; gap: var(--space-2); }
.proj-toggle-btn {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--neutral-600);
  cursor: pointer;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  transition: all .1s;
  user-select: none;
  &:hover { background: var(--neutral-50); }
  &.off { color: var(--neutral-500); }
}
.proj-toggle-dot { width: 6px; height: 6px; border-radius: 50%; transition: background .15s; }

.panel-body-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
.panel-body-pad { padding: var(--space-3) var(--space-4); }
.empty-small { font-size: var(--text-xs); padding: var(--space-4); }

// ── Urgent / Table ──
// split into 2 rows when panel is narrow (≤360px): title·meta on row 1, status·due on row 2 (right-aligned)
.table-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-4);
  border: none;
  border-bottom: 1px solid var(--neutral-50);
  background: transparent;
  text-align: left;
  font: inherit;
  width: 100%;
  &:hover { background: var(--neutral-25); }
  @container (max-width: 360px) {
    flex-wrap: wrap;
    row-gap: 4px;
    .table-left { flex-basis: 100%; }
    .pill { margin-left: auto; }
  }
}
.table-left { flex: 1; min-width: 0; }
.table-title { color: var(--neutral-900); font-weight: 500; font-size: var(--text-sm); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.table-meta { font-size: var(--text-xxs); color: var(--neutral-500); margin-top: 1px; }
.table-due {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  flex-shrink: 0;
  &.table-due-overdue { color: var(--danger-base); font-weight: 600; }
}

// ── Pill ──
.pill {
  /* Tone/shared properties defined in the global .pill in main.scss. Overrides only here. */
  gap: 0;
  padding: 2px 7px;
  flex-shrink: 0;
}

// ── Priority ──
.prio-row { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-2) 0; }
.prio-label {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 60px;
  font-size: var(--text-xs);
  color: var(--neutral-700);
  flex-shrink: 0;
  &.danger  .prio-icon { color: var(--danger-base); }
  &.warning .prio-icon { color: var(--warning-base); }
  &.purple  .prio-icon { color: var(--purple-base); }
  &.primary .prio-icon { color: var(--primary-500); }
  &.success .prio-icon { color: var(--success-base); }
}
.prio-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  &.danger  { background: var(--danger-base); }
  &.warning { background: var(--warning-base); }
  &.primary { background: var(--primary-500); }
  &.success { background: var(--success-base); }
}
.prio-bar-bg { flex: 1; height: 8px; background: var(--neutral-100); border-radius: var(--radius-full); overflow: hidden; }
.prio-bar-fill {
  height: 100%;
  border-radius: var(--radius-full);
  transition: width .3s;
  &.danger  { background: var(--danger-base); }
  &.warning { background: var(--warning-base); }
  &.primary { background: var(--primary-500); }
  &.success { background: var(--success-base); }
  &.purple  { background: var(--purple-base); }
}
.prio-count { font-family: var(--font-mono); font-size: var(--text-xs); color: var(--neutral-500); width: 24px; text-align: right; }

// ── Project Stats ──
.proj-row { padding: var(--space-2) 0; }
.proj-top { display: flex; align-items: center; gap: 6px; margin-bottom: var(--space-1); }
.proj-dot { width: 10px; height: 10px; border-radius: var(--radius-sm); flex-shrink: 0; }
/* Issue and document counts for the project — same muted weight, each with its nav icon.
   (The document count is omitted entirely when the project has none.) */
.proj-total {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}
.proj-docs {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-500);
  cursor: pointer;
  transition: color .1s;
  &:hover { color: var(--primary-500); }
}
.proj-name {
  font-size: var(--text-sm);
  color: var(--neutral-800);
  font-weight: 500;
  flex: 1;
  &.proj-name-link {
    cursor: pointer;
    transition: color .1s;
    &:hover { color: var(--primary-500); }
  }
}
.proj-stat-chip-link {
  cursor: pointer;
  transition: background .1s;
  padding: 1px 6px;
  border-radius: var(--radius-full);
  &:hover { background: var(--neutral-100); }
}
.proj-bar { display: flex; height: 6px; border-radius: var(--radius-full); overflow: hidden; background: var(--neutral-100); }
.proj-seg { min-width: 3px; transition: flex .3s; }
.proj-labels { display: flex; flex-wrap: wrap; gap: var(--space-1); row-gap: 4px; margin-top: 4px; }
.proj-stat-chip {
  display: flex;
  align-items: center;
  gap: 3px;
  font-size: var(--text-xxs);
  color: var(--neutral-600);
  strong { font-family: var(--font-mono); font-weight: 600; color: var(--neutral-800); }
}
.proj-stat-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }

// ── Workload ──
// split team header into 2 rows when panel is narrow (≤319px): name+count on row 1, badge on row 2 (right-aligned)
.team-group {
  & + & { border-top: 2px solid var(--neutral-50); }
  &.expanded .team-group-head { background: var(--neutral-50); }
}
.team-group-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  padding: var(--space-2) var(--space-4);
  background: var(--neutral-25);
  border: none;
  cursor: pointer;
  font: inherit;
  text-align: left;
  transition: background .1s;
  &:hover { background: var(--neutral-50); }
  @container (max-width: 319px) { flex-wrap: wrap; row-gap: 4px; }
}
.team-chev {
  color: var(--neutral-400);
  flex-shrink: 0;
  transition: transform .15s;
  &.open { transform: rotate(90deg); color: var(--neutral-600); }
}
.team-group-name {
  font-size: var(--text-xs);
  font-weight: 700;
  color: var(--neutral-800);
  letter-spacing: .02em;
  @container (max-width: 319px) { letter-spacing: 0; white-space: nowrap; }
}
.team-group-count {
  font-family: var(--font-mono);
  font-size: var(--text-xxs);
  color: var(--neutral-500);
  background: var(--neutral-100);
  padding: 1px 6px;
  border-radius: var(--radius-full);
}
.team-group-badges {
  display: flex;
  gap: 4px;
  align-items: center;
  margin-left: auto;
  @container (max-width: 319px) { margin-left: 0; width: 100%; justify-content: flex-end; }
}

.member-row {
  padding: var(--space-2) var(--space-4);
  border-bottom: 1px solid var(--neutral-50);
  &:last-child { border-bottom: none; }
}
.member-top { display: flex; align-items: center; gap: var(--space-2); margin-bottom: var(--space-1); }
.member-name { font-size: var(--text-xs); font-weight: 600; color: var(--neutral-900); }
.member-badges { margin-left: auto; display: flex; gap: var(--space-1); }
.mbadge {
  display: flex;
  align-items: center;
  gap: 3px;
  font-size: var(--text-xxs);
  color: var(--neutral-500);
  padding: 1px 6px;
  border-radius: var(--radius-full);
  background: var(--neutral-50);
  &.active {
    background: var(--primary-50);
    color: var(--primary-700);
    .mbadge-num { color: var(--primary-600); }
  }
}
.mbadge-num { font-family: var(--font-mono); font-weight: 700; color: var(--neutral-700); font-size: var(--text-xxs); }

.active-list { display: flex; flex-direction: column; gap: 1px; padding-left: 30px; }
.active-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 3px 0;
  cursor: pointer;
  &:hover .active-title { color: var(--primary-600); }
}
.active-proj { font-size: var(--text-xxs); font-weight: 600; flex-shrink: 0; padding: 0 5px; border-radius: var(--radius-full); border: 1px solid; }
.active-title { font-size: var(--text-xs); color: var(--neutral-700); flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

// ── Releases ──
.release-row {
  padding: var(--space-2) 0;
  border-bottom: 1px solid var(--neutral-50);
  &:last-child { border-bottom: none; }
}
.release-top { display: flex; align-items: center; gap: var(--space-2); }
.release-bottom { display: flex; align-items: center; gap: var(--space-3); margin-top: 2px; font-size: var(--text-xs); }

// ── Activity ──
.act-row {
  display: flex;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-4);
  border-bottom: 1px solid var(--neutral-50);
  cursor: pointer;
  transition: background .1s;
  &:last-child { border-bottom: none; }
  &:hover { background: var(--neutral-25); }
}
.act-icon {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: var(--neutral-100);
  color: var(--neutral-500);
  &.created       { background: var(--success-light); color: var(--success-base); }
  &.status_changed { background: var(--primary-50);   color: var(--primary-500); }
}
.act-content { flex: 1; min-width: 0; display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; }
.act-desc { font-size: var(--text-xs); color: var(--neutral-700); flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

// ── Clickable ──
.clickable {
  cursor: pointer;
  border-radius: var(--radius-md);
  &:hover { background: var(--neutral-25); }
}
.clickable-name {
  cursor: pointer;
  color: var(--primary-500) !important;
  transition: color .1s;
  &:hover { color: var(--primary-600) !important; text-decoration: underline; }
}

// ── Popup ──
.popup-overlay {
  backdrop-filter: blur(3px);
  @media (max-width: 768px) { padding: 0; }
}
.popup-card {
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xl);
  display: flex;
  flex-direction: column;
  max-height: 80vh;
  overflow: hidden;
  @media (max-width: 768px) { max-height: 100dvh; border-radius: 0; }
}
.popup-wide { width: 100%; max-width: 1050px; }
.popup-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--space-4) var(--space-5);
  border-bottom: 1px solid var(--neutral-100);
  @media (max-width: 768px) { padding: var(--space-3) var(--space-4); }
}
.popup-title {
  font-family: var(--font-display);
  font-size: var(--text-md);
  font-weight: 600;
  color: var(--neutral-900);
  margin: 0;
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.popup-body { flex: 1; overflow-y: auto; padding: 0 0 var(--space-3) 0; }
.popup-empty { padding: var(--space-4); }
.popup-section-title { font-size: var(--text-xs); font-weight: 600; color: var(--neutral-500); margin-bottom: var(--space-2); display: flex; align-items: center; gap: var(--space-2); }

.popup-list-head {
  display: grid;
  grid-template-columns: 64px 60px 1fr 72px 80px 28px 72px;
  align-items: center;
  justify-items: center;
  gap: var(--space-2);
  cursor: default;
  background: var(--neutral-25);
  border-bottom: 1px solid var(--neutral-100);
  padding: 8px var(--space-4);
  position: sticky;
  top: 0;
  z-index: 1;
  &:hover { background: var(--neutral-25); }
  @media (max-width: 768px) { display: none; }
}
.popup-head-cell {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-500);
  text-transform: uppercase;
  letter-spacing: .04em;
  font-family: var(--font-body);
}
.popup-head-status { justify-self: center; }

.popup-issue-row {
  &:hover { background: var(--neutral-25); }
  & + & { border-top: 1px solid var(--neutral-50); }
  &.desktop-popup-row {
    display: grid;
    grid-template-columns: 64px 60px 1fr 72px 80px 28px 72px;
    align-items: center;
    justify-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-4);
    cursor: pointer;
    border-radius: var(--radius-sm);
    font-size: var(--text-sm);
    .pill { justify-self: center; }
    @media (max-width: 768px) { display: none; }
  }
}
.popup-issue-code { font-family: var(--font-mono); font-size: var(--text-xs); color: var(--neutral-500); text-align: center; }
.popup-issue-title { color: var(--neutral-800); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; justify-self: stretch; text-align: left; }
.popup-issue-assignee {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  .avatar-xs {
    width: 18px;
    height: 18px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: var(--text-xxs);
    font-weight: 600;
    color: #fff;
    flex-shrink: 0;
  }
}
.popup-assignee-link {
  cursor: pointer;
  color: var(--primary-500);
  transition: color .1s;
  &:hover { color: var(--primary-600); text-decoration: underline; }
}
.popup-issue-sub { font-family: var(--font-mono); font-size: var(--text-xs); color: var(--neutral-500); text-align: center; }
.popup-issue-date { font-size: var(--text-xs); color: var(--neutral-500); text-align: right; }

.popup-mobile-row {
  display: none;
  @media (max-width: 768px) {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: var(--space-2) 0;
    cursor: pointer;
    border-radius: var(--radius-sm);
    &:hover { background: var(--neutral-25); }
    & + & { border-top: 1px solid var(--neutral-50); }
  }
}
.popup-mobile-top {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  .popup-issue-code { flex-shrink: 0; }
  .popup-issue-title { flex: 1; min-width: 0; }
}
.popup-mobile-bottom {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  .popup-issue-date { margin-left: auto; }
}

// ── Release popup ──
.popup-release-code { font-family: var(--font-mono); color: var(--primary-500); }
.popup-release-meta {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-5);
  border-bottom: 1px solid var(--neutral-50);
  font-size: var(--text-sm);
  flex-wrap: wrap;
  @media (max-width: 768px) { padding: var(--space-2) var(--space-4); }
}
.popup-release-proj { font-weight: 600; }
.popup-release-date { color: var(--neutral-500); }
.popup-release-status {
  font-size: var(--text-xs);
  font-weight: 500;
  padding: 2px 10px;
  border-radius: var(--radius-full);
  &.planned  { background: var(--primary-50);    color: var(--primary-600); }
  &.released { background: var(--success-light); color: var(--success-dark); }
}

.popup-pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  padding-top: var(--space-3);
  margin-top: var(--space-3);
  border-top: 1px solid var(--neutral-100);
  button {
    padding: 4px 12px;
    border: 1px solid var(--neutral-200);
    border-radius: var(--radius-md);
    background: var(--neutral-0);
    font-size: var(--text-xs);
    color: var(--neutral-600);
    cursor: pointer;
    &:hover:not(:disabled) { background: var(--neutral-50); }
    &:disabled { opacity: .3; cursor: default; }
  }
  span { font-family: var(--font-mono); font-size: var(--text-xs); color: var(--neutral-500); }
}
</style>
