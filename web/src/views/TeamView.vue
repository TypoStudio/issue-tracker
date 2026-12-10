<template>
  <div class="team-wrap">
    <!-- project tab (skip the header teleport when anonymously locked — avoids a crash from a missing Teleport target) -->
    <Teleport v-if="!issueStore.readOnly && headerSlotReady" to=".header-project-slot">
      <div class="flex items-center gap-2">
        <!-- Date range filter: left of the team/project pickers, same pill design -->
        <PeriodPicker
          v-model:from="periodFrom"
          v-model:to="periodTo"
        />
        <ProjectPicker
          v-model="filterProject"
          :projects="issueStore.userProjects"
          all-option
          :all-label="t('views.team.all')"
          :counts="projectTabCounts"
        />
      </div>
    </Teleport>

    <!-- Anonymous (public) view: team workload is for signed-in users only, so show the lock notice -->
    <PublicLockNotice v-if="issueStore.readOnly" />
    <div
      v-else-if="!issueStore.dashboardStats"
      class="team-sections sk-team-sections"
    >
      <section v-for="i in 2" :key="`sk-t-${i}`" class="team-section">
        <header class="team-section-head">
          <Skeleton width="40%" height="16" />
        </header>
        <div
          class="team-page"
          style="display: flex; flex-direction: column; gap: 12px"
        >
          <article
            v-for="m in 3"
            :key="m"
            class="member-card"
            style="padding: 12px"
          >
            <div
              style="
                display: flex;
                align-items: center;
                gap: 10px;
                margin-bottom: 8px;
              "
            >
              <Skeleton width="32" height="32" shape="circle" />
              <Skeleton width="30%" height="14" />
            </div>
            <Skeleton width="100%" height="12" />
            <Skeleton width="80%" height="12" />
          </article>
        </div>
      </section>
    </div>
    <div v-else class="team-sections">
      <div v-if="!teamGroups.length" class="ui-empty empty-msg">{{ t('views.team.noWorkload') }}</div>
      <section
        v-for="group in teamGroups"
        :key="group.teamId"
        class="team-section"
        :class="{ collapsed: !isTeamExpanded(group.teamId) }"
      >
        <header class="team-section-head" @click="toggleTeam(group.teamId)">
          <div class="team-head-main">
          <svg
            class="team-chev"
            :class="{ open: isTeamExpanded(group.teamId) }"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            viewBox="0 0 24 24"
            width="14"
            height="14"
            v-html="actionIcon('chevron-right')"
          ></svg>
          <span
            class="team-color-dot"
            :style="{ background: group.teamColor || 'var(--neutral-300)' }"
            aria-hidden="true"
          ></span>
          <h2 class="team-section-title">{{ group.teamName }}</h2>
            <button
              type="button"
              class="member-toggle-all"
              :title="allMembersCollapsed(group.members) ? t('views.team.expandMembers') : t('views.team.collapseMembers')"
              @click.stop="toggleAllMembers(group.members)"
            >
              <svg
                class="mta-chev"
                :class="{ collapsed: allMembersCollapsed(group.members) }"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                viewBox="0 0 24 24"
                width="12"
                height="12"
                v-html="actionIcon('chevron-down')"
              ></svg>
              {{ allMembersCollapsed(group.members) ? t("views.team.expandMembers") : t("views.team.collapseMembers") }}
            </button>
            <span class="team-section-count">{{
              t("views.team.members", { count: group.members.length })
            }}</span>
          </div>
          <div class="team-section-meta">
            <button
              type="button"
              class="mbadge-btn pill"
              :class="{ active: isTotalActive(group.teamId) }"
              @click.stop="setCategoryFilter(group.teamId, [])"
            >
              <span class="mbadge-num">{{ group.total }}</span>
              {{ t("views.team.assigned") }}
            </button>
            <button
              type="button"
              class="mbadge-btn pill cat-todo"
              :class="{ active: isCategoryActive(group.teamId, 'todo') }"
              @click.stop="setCategoryFilter(group.teamId, ['todo'])"
            >
              <span class="mbadge-num">{{ group.todo }}</span>
              {{ t("category.todo") }}
            </button>
            <button
              type="button"
              class="mbadge-btn pill cat-doing"
              :class="{ active: isCategoryActive(group.teamId, 'doing') }"
              @click.stop="setCategoryFilter(group.teamId, ['doing'])"
            >
              <span class="mbadge-num">{{ group.doing }}</span>
              {{ t("category.doing") }}
            </button>
            <button
              type="button"
              class="mbadge-btn pill cat-done"
              :class="{ active: isCategoryActive(group.teamId, 'done') }"
              @click.stop="setCategoryFilter(group.teamId, ['done'])"
            >
              <span class="mbadge-num">{{ group.done }}</span>
              {{ t("category.done") }}
            </button>
          </div>
        </header>
        <div v-if="isTeamExpanded(group.teamId)" class="team-page">
          <article
            v-for="member in group.members"
            :key="member.id"
            class="member-card"
          >
            <!-- header (click to collapse/expand the card) -->
            <div class="member-header" @click="toggleMember(member.id)">
              <svg
                class="member-chev"
                :class="{ open: isMemberExpanded(member.id) }"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                viewBox="0 0 24 24"
                width="14"
                height="14"
                v-html="actionIcon('chevron-right')"
              ></svg>
              <div class="member-profile">
                <UserAvatar
                  :id="member.id"
                  :name="member.name"
                  :color="member.color"
                  :team-id="member.teamId"
                  :size="32"
                />
                <div>
                  <strong
                    class="member-name member-name-link"
                    @click.stop="
                      issueStore.readOnly || router.push({
                        name: 'profile',
                        params: { id: member.id },
                      })
                    "
                    >{{ member.name }}</strong
                  >
                  <span class="member-role">{{ member.role }}</span>
                </div>
              </div>
              <div class="member-metrics">
                <span
                  class="metric-chip metric-reported"
                  :title="t('views.team.reportedTitle')"
                >
                  <span class="metric-label">{{ t('views.team.reportedShort') }}</span>
                  <span class="metric-num">{{ member.reported }}</span>
                </span>
                <span
                  class="metric-chip metric-assigned"
                  :title="t('views.team.assignedTitle')"
                >
                  <span class="metric-label">{{ t('views.team.assignedShort') }}</span>
                  <span class="metric-num">{{ member.total }}</span>
                </span>
                <span class="completion-badge">{{ member.completion }}%</span>
              </div>
            </div>

            <!-- status bar -->
            <div class="status-bar">
              <div
                v-for="s in issueStore.statusOptions"
                :key="s"
                v-show="member.statusCounts.get(s)"
                class="status-seg"
                :class="statusToneMap[s]"
                :style="{ flex: member.statusCounts.get(s) }"
                :title="`${statusLabelMap[s]}: ${$t('common.itemsCount', { count: member.statusCounts.get(s) })}`"
              ></div>
            </div>
            <div class="status-legend">
              <template v-for="s in issueStore.statusOptions" :key="s">
                <span v-if="member.statusCounts.get(s)" class="legend-chip">
                  <span class="legend-dot" :class="statusToneMap[s]"></span>
                  {{ statusLabelMap[s] }} {{ member.statusCounts.get(s) }}
                </span>
              </template>
            </div>

            <!-- Hidden when collapsed: the body sections, but not the status bar or legend -->
            <div v-show="isMemberExpanded(member.id)" class="member-body">
            <!-- in progress today -->
            <div class="section sec-ip">
              <div class="section-head">
                <span class="section-title">{{
                  t("views.team.todayDoing")
                }}</span>
                <span class="section-count">{{
                  member.inProgress.length
                }}</span>
              </div>
              <div class="sec-body">
                <div v-if="member.inProgress.length === 0" class="ui-empty empty-msg">
                  {{ t("views.team.noTodayDoing") }}
                </div>
                <template v-else>
                  <div
                    v-for="issue in ipSlice(member.id, member.inProgress)"
                    :key="issue.id"
                    class="issue-row row-ip"
                    @click="openIssue(issue)"
                  >
                    <span class="issue-code">{{ issue.code }}</span>
                    <span class="issue-title">{{ issue.title }}</span>
                    <span
                      class="pill pill-sm prio-pill"
                      :class="priorityToneMap[issue.priority]"
                      ><span
                        class="prio-icon"
                        v-html="priorityIcon(issue.priority)"
                      ></span
                      >{{ priorityLabelMap[issue.priority] }}</span
                    >
                    <div class="issue-status" @click.stop>
                      <button
                        class="pill pill-sm"
                        :class="statusToneMap[issue.status]"
                        @click="canEditRow(issue) && toggleMenu('ip-' + issue.id, $event)"
                      >
                        <svg
                          class="pill-cat-icon"
                          viewBox="0 0 24 24"
                          :style="{ color: statusHexMap[issue.status] || '' }"
                          v-html="statusCatIcon(issue.status)"
                        ></svg>{{ statusLabelMap[issue.status] }}
                        <svg
                          v-if="canEditRow(issue)"
                          class="pill-chev"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          viewBox="0 0 24 24"
                          width="10"
                          height="10"
                          v-html="actionIcon('chevron-down')"
                        ></svg>
                      </button>
                    </div>
                    <span class="issue-due">{{
                      getDueText(issue.endDate)
                    }}</span>
                  </div>
                </template>
              </div>
              <div class="mini-pager">
                <button
                  :disabled="getIpPage(member.id) <= 0"
                  @click="setIpPage(member.id, getIpPage(member.id) - 1)"
                >
                  &lsaquo;
                </button>
                <span
                  >{{ getIpPage(member.id) + 1 }} /
                  {{ ipPages(member.inProgress) }}</span
                >
                <button
                  :disabled="
                    getIpPage(member.id) >= ipPages(member.inProgress) - 1
                  "
                  @click="setIpPage(member.id, getIpPage(member.id) + 1)"
                >
                  &rsaquo;
                </button>
              </div>
            </div>

            <!-- all assigned issues -->
            <div class="section sec-all">
              <div class="section-head">
                <span class="section-title">{{
                  t("views.team.allAssignedIssues")
                }}</span>
                <span class="section-count">{{ member.allTotal }}</span>
                <div class="section-head-filter">
                  <StatusCategoryFilter
                    v-model="filterStatusCategory"
                    :open="!!statusCatOpenMap[member.id]"
                    @update:open="
                      (v) => {
                        for (const k of Object.keys(statusCatOpenMap))
                          statusCatOpenMap[k] = false;
                        if (v) statusCatOpenMap[member.id] = true;
                      }
                    "
                    :title="t('views.team.statusFilter')"
                    align-end
                  />
                </div>
              </div>
              <div class="sec-body">
                <div v-if="member.allLoading && member.all.length === 0">
                  <!-- desktop skeleton -->
                  <div
                    v-for="i in 3"
                    :key="`sk-all-d-${i}`"
                    class="issue-row row-all up-sk-desktop"
                  >
                    <Skeleton width="56px" height="14px" />
                    <Skeleton width="60%" height="14px" />
                    <Skeleton
                      width="64px"
                      height="20px"
                      radius="var(--radius-full)"
                      style="margin-left: auto"
                    />
                    <Skeleton
                      width="76px"
                      height="20px"
                      radius="var(--radius-full)"
                    />
                    <Skeleton width="80px" height="12px" />
                  </div>
                  <!-- mobile skeleton -->
                  <div
                    v-for="i in 3"
                    :key="`sk-all-m-${i}`"
                    class="issue-row row-all up-sk-mobile"
                  >
                    <Skeleton
                      width="80%"
                      height="14px"
                      style="grid-column: 1 / -1"
                    />
                    <Skeleton
                      width="56px"
                      height="12px"
                      style="grid-row: 2; grid-column: 1"
                    />
                  </div>
                </div>
                <div v-else-if="!member.all.length" class="ui-empty empty-msg">
                  {{ t("views.team.noAssignedIssues") }}
                </div>
                <template v-else>
                  <div
                    v-for="issue in (member.all as Issue[])"
                    :key="issue.id"
                    class="issue-row row-all"
                    @click="openIssue(issue)"
                  >
                    <span class="issue-code">{{ issue.code }}</span>
                    <span class="issue-title">{{ issue.title }}</span>
                    <span
                      class="pill pill-sm prio-pill"
                      :class="priorityToneMap[issue.priority]"
                      ><span
                        class="prio-icon"
                        v-html="priorityIcon(issue.priority)"
                      ></span
                      >{{ priorityLabelMap[issue.priority] }}</span
                    >
                    <div class="issue-status" @click.stop>
                      <button
                        class="pill pill-sm"
                        :class="statusToneMap[issue.status]"
                        @click="canEditRow(issue) && toggleMenu('all-' + issue.id, $event)"
                      >
                        <svg
                          class="pill-cat-icon"
                          viewBox="0 0 24 24"
                          :style="{ color: statusHexMap[issue.status] || '' }"
                          v-html="statusCatIcon(issue.status)"
                        ></svg>{{ statusLabelMap[issue.status] }}
                        <svg
                          v-if="canEditRow(issue)"
                          class="pill-chev"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          viewBox="0 0 24 24"
                          width="10"
                          height="10"
                          v-html="actionIcon('chevron-down')"
                        ></svg>
                      </button>
                    </div>
                    <span
                      class="issue-date"
                      :class="{ 'is-fallback': !(issue.startDate && issue.endDate) }"
                      :title="
                        issue.startDate && issue.endDate
                          ? t('views.team.scheduleRange')
                          : t('views.team.createdUpdatedRange')
                      "
                      >{{ effRange(issue) }}</span
                    >
                  </div>
                </template>
              </div>
              <div class="mini-pager">
                <button
                  :disabled="member.allPage <= 1"
                  @click="loadMemberAll(member.id, member.allPage - 1)"
                >
                  &lsaquo;
                </button>
                <span>{{ member.allPage }} / {{ member.allTotalPages }}</span>
                <button
                  :disabled="member.allPage >= member.allTotalPages"
                  @click="loadMemberAll(member.id, member.allPage + 1)"
                >
                  &rsaquo;
                </button>
              </div>
            </div>
            </div>
          </article>
        </div>
      </section>
    </div>
    <!-- Status change popup — same HeaderFilter component used by the column filter -->
    <HeaderFilter
      headless
      :anchor="menuAnchor"
      :open="!!menuOpen"
      :model-value="currentMenuStatus"
      :options="statusFilterOptions"
      :search-placeholder="t('views.headerFilter.searchPlaceholder')"
      @update:model-value="(v) => setStatus(menuIssueId, v as IssueStatus)"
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

    <IssueDetailModal
      v-if="selectedIssue"
      :issue="selectedIssue"
      @close="selectedIssue = null"
      @switch-issue="(i) => (selectedIssue = i)"
      @filter-tag="(tag) => router.push(issueStore.readOnly ? { path: issueStore.publicBasePath, query: { tag } } : { path: '/issues', query: { tag } })"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, reactive, watch, onMounted, onUnmounted, nextTick } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { useIssueStore } from "@/stores/issueStore";
import type { Issue, IssueStatus } from "@/types/issue";
import {
  statusLabelMap,
  statusHexMap,
  statusToneMap,
  priorityLabelMap,
  priorityToneMap,
  formatShortDate,
  getDueText,
  getStatusCategory,
  statusCategories,
  priorityIcon,
  countOpenStatusMap,
  statusCatIcon,
} from "@/utils/issue";
import { actionIcon } from "@/utils/uiIcons";
import IssueDetailModal from "@/components/IssueDetailModal.vue";
import { useOpenIssue } from "@/composables/useOpenIssue";
import LoadingInline from "@/components/LoadingInline.vue";
import Skeleton from "@/components/Skeleton.vue";
import HeaderFilter from "@/components/HeaderFilter.vue";
import ProjectPicker from "@/components/ProjectPicker.vue";
import PublicLockNotice from "@/components/PublicLockNotice.vue";
import StatusCategoryFilter from "@/components/StatusCategoryFilter.vue";
import PeriodPicker from "@/components/PeriodPicker.vue";
import UserAvatar from "@/components/UserAvatar.vue";
import { useIssuePermission } from "@/composables/useIssuePermission";

const { t } = useI18n();
const issueStore = useIssueStore();
const { canEditIssue } = useIssuePermission();
// Status pills only open the menu for issues the user may edit (IST-72).
const canEditRow = (issue: Issue) => !issueStore.readOnly && canEditIssue(issue);
const router = useRouter();
const route = useRoute();

// Readiness flag for teleporting into the header project slot (.header-project-slot) — only teleport once the target exists in the DOM.
// Landing here directly via refresh can leave the shell's slot missing, and Teleport would mount against a null target and crash.
const headerSlotReady = ref(false);
onMounted(async () => {
  for (let i = 0; i < 10; i++) {
    if (typeof document !== "undefined" && document.querySelector(".header-project-slot")) break;
    await nextTick();
  }
  headerSlotReady.value = true;
});

const selectedIssue = ref<Issue | null>(null);
// Page view mode navigates to the dedicated page; otherwise the usual modal.
const openIssue = useOpenIssue((i) => { selectedIssue.value = i });
const categoryLabel = (cat: string) =>
  cat === "todo"
    ? t("category.todo")
    : cat === "doing"
    ? t("category.doing")
    : cat === "done"
    ? t("category.done")
    : t("category.other");

// close popup on back navigation
watch(selectedIssue, (val, old) => {
  if (val && !old) history.pushState({ modal: true }, "");
});
const onPopState = () => {
  if (selectedIssue.value) {
    selectedIssue.value = null;
  }
};
const onKeydown = (e: KeyboardEvent) => {
  if (e.key === "Escape") {
    e.stopPropagation();
    if (selectedIssue.value) selectedIssue.value = null;
  }
};
onMounted(() => {
  window.addEventListener("popstate", onPopState);
  window.addEventListener("keydown", onKeydown);
});
onUnmounted(() => {
  window.removeEventListener("popstate", onPopState);
  window.removeEventListener("keydown", onKeydown);
});

const menuOpen = ref<string | null>(null);
const menuAnchor = ref<HTMLElement | null>(null);
const statusFilterOptions = computed(() =>
  issueStore.statusOptions.map((s) => ({
    value: s,
    label: statusLabelMap[s] || s,
    color: statusHexMap[s] || "",
  }))
);
const toggleMenu = (key: string, event: MouseEvent) => {
  if (menuOpen.value === key) {
    menuOpen.value = null;
    return;
  }
  menuAnchor.value = event.currentTarget as HTMLElement;
  menuOpen.value = key;
};
const menuIssueId = computed(() =>
  menuOpen.value ? menuOpen.value.replace(/^(ip|all)-/, "") : ""
);
const currentMenuStatus = computed(() => {
  const id = menuIssueId.value;
  if (!id) return "";
  const it = issueStore.issues.find((i) => i.id === id);
  return it?.status || "";
});
const setStatus = (id: string, s: IssueStatus) => {
  issueStore.updateIssue(id, { status: s });
  menuOpen.value = null;
};

const categoryToneMap: Record<string, string> = {
  todo: "neutral",
  doing: "primary",
  done: "success",
};
const categoryFilterOptions = computed(() =>
  statusCategories.map((c) => ({
    value: c,
    label: categoryLabel(c),
    tone: categoryToneMap[c] || "neutral",
  }))
);
const filterStatusCategory = ref<string[]>([]);
const statusCatOpenMap = reactive<Record<string, boolean>>({});
const closeStatusCategoryMenus = () => {
  for (const key of Object.keys(statusCatOpenMap))
    statusCatOpenMap[key] = false;
};
onMounted(() => {
  document.addEventListener("click", closeStatusCategoryMenus);
});
onUnmounted(() => {
  document.removeEventListener("click", closeStatusCategoryMenus);
});
const filterStatusCategoryByTeam = reactive<Record<string, string[]>>({});
const getCategoryFilter = (teamId: string) =>
  filterStatusCategoryByTeam[teamId || ""] || [];
const filterProject = ref("");
// Project scope lives in the URL (?project=<id>) so the sidebar project list can drive this view
// the same way it drives the issue list.
const applyProjectFromUrl = () => {
  const q = String(route.query.project || "");
  if (!q) { filterProject.value = ""; return; }
  const match = issueStore.userProjects.find((p) => p.id === q || p.prefix === q);
  filterProject.value = match ? match.id : q;
};
applyProjectFromUrl();
watch(() => route.query.project, () => applyProjectFromUrl());
watch(filterProject, (v) => {
  if (String(route.query.project || "") === v) return;
  const query: Record<string, any> = { ...route.query };
  if (v) query.project = v;
  else delete query.project;
  router.replace({ query });
});

// ── Date range filter (inclusive YYYY-MM-DD, '' = all time) ──
// Feeds the backend's date-overlap filter directly (start~due, falling back to created~updated). PeriodPicker owns the presets and custom range.
const periodFrom = ref("");
const periodTo = ref("");
const periodActive = computed(() => !!periodFrom.value || !!periodTo.value);

// With a range active this aggregates separately, leaving the shared dashboardStats untouched. The previous value is kept until the new one arrives, to avoid flicker while loading.
const periodStats = ref<
  Awaited<ReturnType<typeof issueStore.loadTeamStats>> | null
>(null);
const activeStats = computed(() =>
  periodActive.value
    ? periodStats.value ?? issueStore.dashboardStats
    : issueStore.dashboardStats
);
const loadPeriodStats = async () => {
  if (!periodActive.value) {
    periodStats.value = null;
    return;
  }
  try {
    periodStats.value = await issueStore.loadTeamStats({
      periodFrom: periodFrom.value || undefined,
      periodTo: periodTo.value || undefined,
    });
  } catch {
    /* keep prev */
  }
};

// Date range display: the start~due span when both exist, otherwise created~updated
const effRange = (issue: Issue) => {
  if (issue.startDate && issue.endDate)
    return `${formatShortDate(issue.startDate)} - ${formatShortDate(issue.endDate)}`;
  return `${formatShortDate(issue.createdAt || "")} - ${formatShortDate(issue.updatedAt || issue.createdAt || "")}`;
};
const projOpenCount = (pid: string) =>
  countOpenStatusMap(issueStore.dashboardStats?.byProjectStatus?.[pid]);
const allProjOpenCount = computed(() => {
  const by = issueStore.dashboardStats?.byProjectStatus || {};
  const visible = new Set(issueStore.userProjects.map((p) => p.id));
  let s = 0;
  for (const pid of Object.keys(by))
    if (visible.has(pid)) s += countOpenStatusMap((by as any)[pid]);
  return s;
});
const projectTabCounts = computed<Record<string, number>>(() => {
  const out: Record<string, number> = { "": allProjOpenCount.value };
  for (const p of issueStore.userProjects) out[p.id] = projOpenCount(p.id);
  return out;
});
const isStatusPassing = (s: string, teamId: string = "") => {
  if (
    filterStatusCategory.value.length &&
    !filterStatusCategory.value.includes(getStatusCategory(s))
  )
    return false;
  const cats = getCategoryFilter(teamId);
  if (cats.length && !cats.includes(getStatusCategory(s))) return false;
  return true;
};

const todayStr = new Date().toISOString().slice(0, 10);

// per-member pager state (in-progress today uses client-side paging within the stats list)
const ipPageOf = reactive<Record<string, number>>({});
const getIpPage = (id: string) => ipPageOf[id] ?? 0;

// per-member "all assigned issues": server-side paging
const memberAll = reactive<
  Record<
    string,
    {
      items: Issue[];
      page: number;
      pageSize: number;
      total: number;
      totalPages: number;
      loading: boolean;
    }
  >
>({});
const ALL_PER = 10;
const IP_PER = 3;
const getMemberAll = (id: string) =>
  memberAll[id] || {
    items: [],
    page: 1,
    pageSize: ALL_PER,
    total: 0,
    totalPages: 1,
    loading: false,
  };

const loadMemberAll = async (assigneeId: string, page = 1) => {
  const a = issueStore.accessibleAssignees.find((x) => x.id === assigneeId);
  const teamId = a?.teamId || "";
  const statusList = issueStore.statusOptions.filter((s) =>
    isStatusPassing(s, teamId)
  );
  const allStatusShown = statusList.length === issueStore.statusOptions.length;
  memberAll[assigneeId] = { ...getMemberAll(assigneeId), loading: true, page };
  try {
    const res = await issueStore.searchIssuesPaged({
      assigneeId,
      projectId: filterProject.value || undefined,
      status: !allStatusShown ? statusList.join(",") : undefined,
      periodFrom: periodFrom.value || undefined,
      periodTo: periodTo.value || undefined,
      page,
      pageSize: ALL_PER,
      sortBy: "updatedAt",
      sortOrder: "desc",
    });
    memberAll[assigneeId] = {
      items: res.items as Issue[],
      page: res.page,
      pageSize: res.pageSize,
      total: res.total,
      totalPages: res.totalPages,
      loading: false,
    };
  } catch (e) {
    memberAll[assigneeId] = { ...getMemberAll(assigneeId), loading: false };
  }
};

// assignee scope for team workload — master follows the top team selector (ignores sidebar mine/all),
// non-master sees their own team only (= accessibleAssignees).
const viewAssignees = computed(() =>
  issueStore.isMasterUser
    ? issueStore.teamAssignees
    : issueStore.accessibleAssignees
);

const expandedTeams = reactive<Record<string, boolean>>({});
const isTeamExpanded = (teamId: string) => !!expandedTeams[teamId];
const toggleTeam = (teamId: string) => {
  expandedTeams[teamId] = !expandedTeams[teamId];
  if (expandedTeams[teamId]) {
    for (const a of viewAssignees.value) {
      if ((a.teamId || "") === teamId) loadMemberAll(a.id, 1);
    }
  }
};
// auto-expand own team
watch(
  () => issueStore.currentAssignee?.teamId,
  (tid) => {
    if (tid && expandedTeams[tid] === undefined) expandedTeams[tid] = true;
  },
  { immediate: true }
);

// Per-member card collapse/expand — collapsed shows only the header and status bar. Expanded by default.
const expandedMembers = reactive<Record<string, boolean>>({});
const isMemberExpanded = (id: string) => expandedMembers[id] !== false;
const toggleMember = (id: string) => {
  expandedMembers[id] = !isMemberExpanded(id);
};
const allMembersCollapsed = (members: { id: string }[]) =>
  members.length > 0 && members.every((m) => !isMemberExpanded(m.id));
// Team bar button: collapse everything if any card is expanded, expand everything if all are collapsed.
const toggleAllMembers = (members: { id: string }[]) => {
  const expand = allMembersCollapsed(members);
  for (const m of members) expandedMembers[m.id] = expand;
};

const reloadAllMembers = () => {
  for (const a of viewAssignees.value) {
    if (isTeamExpanded(a.teamId || "")) loadMemberAll(a.id, 1);
  }
};

watch(filterStatusCategory, () => reloadAllMembers(), { deep: true });
watch(filterStatusCategoryByTeam, () => reloadAllMembers(), { deep: true });
watch(filterProject, () => reloadAllMembers());
watch([periodFrom, periodTo], () => {
  loadPeriodStats();
  reloadAllMembers();
});
watch(
  () => viewAssignees.value.length,
  () => reloadAllMembers()
);
watch(
  () => issueStore.selectedTeamId,
  () => {
    loadPeriodStats();
    reloadAllMembers();
  }
);
watch(
  () => issueStore.issues.length,
  () => reloadAllMembers()
);
watch(
  () => issueStore.issueMutationCount,
  () => {
    reloadAllMembers();
    issueStore.loadDashboardStats({ force: true }).catch(() => {});
    loadPeriodStats();
  }
);
onMounted(() => {
  reloadAllMembers();
});

const refreshing = ref(false);
const refresh = async () => {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    await issueStore.refreshMeta();
    await issueStore.loadDashboardStats({ force: true });
    await loadPeriodStats();
    reloadAllMembers();
  } catch (e) {
    console.error(e);
  }
  setTimeout(() => {
    refreshing.value = false;
  }, 500);
};
// view:refresh event dispatched by the App.vue header refresh button → calls the local refresh handler.
const onViewRefresh = () => { refresh(); };
onMounted(() => window.addEventListener('view:refresh', onViewRefresh));
onUnmounted(() => window.removeEventListener('view:refresh', onViewRefresh));

const members = computed(() => {
  const myTeamId = issueStore.currentAssignee?.teamId || "";
  const list = viewAssignees.value.map((assignee) => {
    const s = activeStats.value?.byAssignee?.[assignee.id];
    const total = s?.total ?? 0;
    const reported = activeStats.value?.byReporter?.[assignee.id] ?? 0;
    const done = s?.done ?? 0;
    const statusCountsObj = s?.statusCounts ?? {};
    const completion = total ? Math.round((done / total) * 100) : 0;
    const statusCounts = new Map<string, number>();
    const statusCountsRaw = new Map<string, number>();
    for (const [k, v] of Object.entries(statusCountsObj)) {
      statusCountsRaw.set(k, v as number);
      if (!isStatusPassing(k, assignee.teamId || "")) continue;
      statusCounts.set(k, v as number);
    }
    const inProgress = (s?.inProgress || []).filter(
      (i: any) =>
        isStatusPassing(i.status, assignee.teamId || "") &&
        (!filterProject.value || i.projectId === filterProject.value)
    ) as Issue[];
    const data = getMemberAll(assignee.id);
    return {
      ...assignee,
      total,
      reported,
      done,
      inProgress,
      completion,
      statusCounts,
      statusCountsRaw,
      all: data.items as Issue[],
      allTotal: data.total,
      allPage: data.page,
      allTotalPages: data.totalPages,
      allLoading: data.loading,
    };
  });
  return list.sort((a, b) => {
    const aMine = myTeamId && a.teamId === myTeamId ? 0 : 1;
    const bMine = myTeamId && b.teamId === myTeamId ? 0 : 1;
    if (aMine !== bMine) return aMine - bMine;
    return (a.name || "").localeCompare(b.name || "");
  });
});

// per-team > member groups
const teamGroups = computed(() => {
  const myTeamId = issueStore.currentAssignee?.teamId || "";
  const byTeam = new Map<
    string,
    {
      teamId: string;
      teamName: string;
      teamColor: string;
      members: any[];
      total: number;
      todo: number;
      doing: number;
      done: number;
    }
  >();
  for (const m of members.value) {
    const teamId = m.teamId || "";
    const teamName = teamId
      ? issueStore.getTeamName(teamId) || ""
      : t("views.team.teamNone");
    const teamColor = teamId
      ? issueStore.teams.find((tm) => tm.id === teamId)?.color || ""
      : "";
    if (!byTeam.has(teamId))
      byTeam.set(teamId, {
        teamId,
        teamName,
        teamColor,
        members: [],
        total: 0,
        todo: 0,
        doing: 0,
        done: 0,
      });
    const g = byTeam.get(teamId)!;
    g.members.push(m);
    g.total += m.total;
    for (const [status, cnt] of m.statusCountsRaw as Map<string, number>) {
      const cat = getStatusCategory(status);
      if (cat === "todo") g.todo += cnt;
      else if (cat === "doing") g.doing += cnt;
      else if (cat === "done") g.done += cnt;
    }
  }
  return [...byTeam.values()].sort((a, b) => {
    const aMine = myTeamId && a.teamId === myTeamId ? 0 : 1;
    const bMine = myTeamId && b.teamId === myTeamId ? 0 : 1;
    if (aMine !== bMine) return aMine - bMine;
    return a.teamName.localeCompare(b.teamName);
  });
});

// always expand the first team on page load
watch(
  () => (teamGroups.value.length ? teamGroups.value[0]!.teamId : ""),
  (firstId) => {
    if (firstId && expandedTeams[firstId] === undefined)
      expandedTeams[firstId] = true;
  },
  { immediate: true }
);

const setCategoryFilter = (teamId: string, cats: string[]) => {
  filterStatusCategoryByTeam[teamId || ""] = cats;
};
const isCategoryActive = (teamId: string, cat: string) => {
  const f = getCategoryFilter(teamId);
  return f.length === 1 && f[0] === cat;
};
const isTotalActive = (teamId: string) =>
  getCategoryFilter(teamId).length === 0;

const ipSlice = (id: string, list: Issue[]) =>
  list.slice(getIpPage(id) * IP_PER, (getIpPage(id) + 1) * IP_PER);
const ipPages = (list: Issue[]) => Math.max(1, Math.ceil(list.length / IP_PER));
const setIpPage = (id: string, p: number) => {
  ipPageOf[id] = p;
};
</script>

<style scoped lang="scss">
.team-wrap {
  height: 100%;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* ── Page Toolbar ── */
.page-toolbar {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-4);
}

.team-tab-bar {
  margin-bottom: var(--space-3);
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
  padding: 3px 8px;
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

.team-sections {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}

.team-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);

  &.collapsed .team-section-head {
    border-bottom-color: transparent;
    padding-bottom: 0;
  }
}

.team-section-head {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: 0 var(--space-1);
  border-bottom: 1px solid var(--neutral-100);
  padding-bottom: var(--space-2);
  cursor: pointer;
  user-select: none;
  flex-wrap: wrap;

  &:hover {
    background: var(--neutral-25);
  }
}

/* Group 1: team name, collapse button and member count (kept as one unit on narrow screens) */
.team-head-main {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
  flex-wrap: wrap;
}

.team-chev {
  color: var(--neutral-500);
  flex-shrink: 0;
  transition: transform 0.15s;

  &.open {
    transform: rotate(90deg);
  }
}

.team-color-dot {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: var(--radius-sm);
  flex-shrink: 0;
}

.team-section-title {
  font-family: var(--font-display);
  font-size: var(--text-lg);
  font-weight: 700;
  text-wrap: nowrap;
  color: var(--neutral-900);
  margin: 0;
}

.team-section-meta {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-left: auto;
  flex-wrap: wrap;
}

.team-section-count {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-500);
  background: var(--neutral-50);
  padding: 2px 8px;
  border-radius: var(--radius-full);
}

/* Team bar: collapse/expand all members */
.member-toggle-all {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: var(--text-xxs);
  color: var(--neutral-600);
  background: var(--neutral-50);
  border: 1px solid transparent;
  border-radius: var(--radius-full);
  padding: 2px 8px;
  cursor: pointer;
  transition: all 0.1s;

  &:hover {
    color: var(--primary-600);
    filter: brightness(0.96);
  }

  .mta-chev {
    flex-shrink: 0;
    transition: transform 0.15s;

    &.collapsed {
      transform: rotate(-90deg);
    }
  }
}

.mbadge {
  display: flex;
  align-items: center;
  gap: 3px;
  font-size: var(--text-xxs);
  color: var(--neutral-600);
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--neutral-50);

  &.active {
    background: var(--primary-50);
    color: var(--primary-700);

    .mbadge-num {
      color: var(--primary-600);
    }
  }

  &.done {
    background: var(--success-light);
    color: var(--success-dark);

    .mbadge-num {
      color: var(--success-dark);
    }
  }
}

.mbadge-num {
  font-family: var(--font-mono);
  font-weight: 700;
  color: var(--neutral-800);
  font-size: var(--text-xs);
}

.mbadge-btn {
  display: flex;
  align-items: center;
  gap: 3px;
  font-size: var(--text-xs);
  color: var(--neutral-600);
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--neutral-50);
  border: 1px solid transparent;
  font-family: var(--font-mono);
  cursor: pointer;
  transition: all 0.1s;

  &:hover {
    filter: brightness(0.96);
  }

  .mbadge-num {
    font-family: var(--font-mono);
    font-weight: 700;
    color: var(--neutral-800);
    font-size: var(--text-xs);
  }

  &.active {
    border-color: var(--primary-400);
    box-shadow: 0 0 0 2px var(--primary-50);
  }

  &.cat-todo {
    background: var(--neutral-100);
    color: var(--neutral-700);
  }

  &.cat-doing {
    background: var(--primary-50);
    color: var(--primary-700);

    .mbadge-num {
      color: var(--primary-600);
    }
  }

  &.cat-done {
    background: var(--success-light);
    color: var(--success-dark);

    .mbadge-num {
      color: var(--success-dark);
    }
  }
}

.section-head-filter {
  margin-left: auto;

  :deep(.hf-btn) {
    height: 22px;
    padding: 0 10px;
    font-size: var(--text-xxs);
    border-radius: var(--radius-full);
    background: var(--neutral-100);
    border: 1px solid transparent;
    color: var(--neutral-600);
    font-weight: 500;

    &.active {
      background: var(--primary-50);
      color: var(--primary-600);
      border-color: var(--primary-300);
    }
  }
}

.team-page {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-5);
}

.member-card {
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xs);
  padding: var(--space-4) var(--space-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  container-type: inline-size;
}

@container (max-width: 500px) {
  .row-ip,
  .row-all {
    display: grid !important;
    grid-template-columns: auto 1fr auto auto;
    grid-template-rows: auto auto;
    column-gap: var(--space-2);
    row-gap: 4px;

    .issue-code {
      grid-row: 2;
      grid-column: 1;
    }
    .issue-title {
      grid-row: 1;
      grid-column: 1 / -1;
      min-width: 0;
    }
    .prio-pill {
      grid-row: 2;
      grid-column: 2;
      justify-self: start;
      margin: 0;
    }
    .issue-status {
      grid-row: 2;
      grid-column: 3;
      justify-self: start;
      margin: 0;
    }
    .issue-due,
    .issue-date {
      grid-row: 2;
      grid-column: 4;
      justify-self: end;
      margin: 0;
    }
  }
  .up-sk-desktop {
    display: none !important;
  }
  .up-sk-mobile {
    display: grid !important;
  }
}
@container (min-width: 501px) {
  .up-sk-mobile {
    display: none !important;
  }
}

/* ── Header ── */
.member-header {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  cursor: pointer;
  user-select: none;
}

.member-chev {
  color: var(--neutral-400);
  flex-shrink: 0;
  transition: transform 0.15s;

  &.open {
    transform: rotate(90deg);
  }
}

.member-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.member-profile {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.member-name {
  display: block;
  font-size: var(--text-md);
  font-weight: 700;
  color: var(--neutral-900);
  font-family: var(--font-display);

  &-link {
    cursor: pointer;
    color: var(--primary-500);
    transition: color 0.1s;

    &:hover {
      color: var(--primary-600);
      text-decoration: underline;
    }
  }
}

.member-role {
  font-size: var(--text-xs);
  color: var(--neutral-500);
}

.member-metrics {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  justify-content: flex-end;
  margin-left: auto;
}

/* Reported (created) and assigned issue counts for the current range */
.metric-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-xxs);
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--neutral-50);
  color: var(--neutral-600);

  .metric-num {
    font-family: var(--font-mono);
    font-weight: 700;
    font-size: var(--text-xs);
    color: var(--neutral-800);
  }

  &.metric-reported {
    background: var(--info-light, var(--neutral-50));
    color: var(--info-dark, var(--neutral-600));

    .metric-num { color: var(--info-dark, var(--neutral-800)); }
  }
  &.metric-assigned {
    background: var(--primary-50);
    color: var(--primary-700);

    .metric-num { color: var(--primary-600); }
  }
}

.completion-badge {
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--neutral-600);
  background: var(--neutral-50);
  padding: 2px 10px;
  border-radius: var(--radius-full);
}

/* ── Status Bar ── */
.status-bar {
  display: flex;
  height: 6px;
  border-radius: var(--radius-full);
  overflow: hidden;
  background: var(--neutral-100);
}

.status-seg {
  min-width: 4px;
  transition: flex 0.3s;

  &.neutral {
    background: var(--neutral-400);
  }
  &.info {
    background: var(--info-base);
  }
  &.primary {
    background: var(--primary-500);
  }
  &.warning {
    background: var(--warning-base);
  }
  &.success {
    background: var(--success-base);
  }
  &.danger {
    background: var(--danger-base);
  }
}

.status-legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.legend-chip {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-xs);
  color: var(--neutral-600);
}

.legend-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;

  &.neutral {
    background: var(--neutral-400);
  }
  &.info {
    background: var(--info-base);
  }
  &.primary {
    background: var(--primary-500);
  }
  &.warning {
    background: var(--warning-base);
  }
  &.success {
    background: var(--success-base);
  }
  &.danger {
    background: var(--danger-base);
  }
}

/* ── Sections ── */
.section {
  border-top: 1px solid var(--neutral-50);
  padding-top: var(--space-3);

  &.sec-ip .sec-body {
    min-height: 92px;
  }
}

.section-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}

.section-count {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: 600;
  background: var(--neutral-100);
  color: var(--neutral-500);
  padding: 0 6px;
  border-radius: var(--radius-full);
}

.empty-msg {
  font-size: var(--text-xs);
  padding: var(--space-1) 0;
}

/* ── Issue Row (grid) ── */
.up-sk-desktop {
  display: flex;
}
.up-sk-mobile {
  display: none;
}

.issue-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px var(--space-2);
  padding: 5px 0;
  font-size: var(--text-sm);
  cursor: pointer;
  border-radius: var(--radius-sm);

  &:hover {
    background: var(--neutral-25);
  }
  & + & {
    border-top: 1px solid var(--neutral-50);
  }

  .issue-code {
    flex: 0 0 auto;
    min-width: 56px;
  }
  .issue-title {
    flex: 1 1 140px;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .prio-pill {
    flex: 0 0 auto;
  }
  .issue-status {
    flex: 0 0 auto;
    min-width: 0;

    .pill {
      max-width: 100%;
    }
  }
  .issue-date {
    flex: 0 0 auto;
    white-space: nowrap;
    margin-left: auto;
  }
}

.issue-code {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-500);
  cursor: pointer;
  white-space: nowrap;

  &:hover {
    color: var(--primary-500);
  }
}

.issue-title {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--neutral-800);
  min-width: 0;
  cursor: pointer;

  &:hover {
    color: var(--primary-600);
  }
}

.issue-status {
  position: relative;
  justify-self: center;
}

.issue-due {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  text-align: right;
}

.issue-date {
  font-size: var(--text-xxs);
  color: var(--neutral-500);
  text-align: right;
  white-space: nowrap;

  /* Dimmed slightly when start/due are empty and created~updated is shown instead */
  &.is-fallback {
    font-style: italic;
    opacity: 0.75;
  }
}

/* ── Pill ── */
.pill {
  /* Tone/shared properties defined in the global .pill in main.scss. Overrides only here. */
  gap: 4px;
  flex-shrink: 0;
  border: none;
  outline: none;
}

.pill-sm {
  cursor: default;
  justify-self: center;
}

/* ── Mini Pager ── */
.mini-pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  margin-top: var(--space-1);

  button {
    width: 24px;
    height: 24px;
    border: 1px solid var(--neutral-200);
    border-radius: var(--radius-sm);
    background: var(--neutral-0);
    color: var(--neutral-600);
    font-size: var(--text-sm);
    display: flex;
    align-items: center;
    justify-content: center;

    &:hover:not(:disabled) {
      background: var(--neutral-50);
    }
    &:disabled {
      opacity: 0.3;
      cursor: default;
    }
  }

  span {
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    color: var(--neutral-500);
  }
}

@media (max-width: 960px) {
  .team-page {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 768px) {
  /* do not hide status/duration below 768px; show in 2-row grid via card container query (@container max-width: 500px) */
  .status-toggles {
    flex-wrap: wrap;
  }

  /* team section header: title/count on 1 line, category buttons on 2 lines */
  .team-section-head {
    flex-wrap: wrap;
    row-gap: var(--space-2);
  }
  .team-section-meta {
    flex: 1 0 100%;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: var(--space-2);
  }
}
</style>
