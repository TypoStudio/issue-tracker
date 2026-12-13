<template>
  <div class="settings-wrap">
      <!-- team management (master only) -->
      <section v-if="authStore.isMaster" class="card" :class="{ 'sec-collapsed': isSecCollapsed('teams') }">
        <h2 class="card-title sec-head sec-toggle" @click="toggleSec('teams')">
          <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('users')"></svg>
          {{ t('views.userManage.teamManagement') }}
          <span class="card-count">{{ issueStore.teams.length }}</span>
        <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
        <div class="team-list">
          <div v-if="!issueStore.teams.length" class="ui-empty team-empty-msg">{{ t('views.userManage.noTeams') }}</div>
          <div
            v-for="(team, idx) in issueStore.teams"
            :key="team.id"
            class="team-row"
            :class="{ dragging: teamDragIdx === idx, 'drag-over': teamDropIdx === idx }"
            draggable="true"
            @dragstart="onTeamDragStart(idx, $event)"
            @dragover.prevent="teamDropIdx = idx"
            @dragleave="onTeamDragLeave(idx)"
            @drop.prevent="onTeamDrop(idx)"
            @dragend="onTeamDragEnd"
          >
            <template v-if="editingTeam === team.id">
              <input v-model="editTeamData.color" type="color" class="field-color" />
              <input v-model="editTeamData.name" class="field field-sm" :placeholder="t('views.userManage.teamNamePlaceholder')" />
              <button class="btn-action save" :disabled="teamSavingId === team.id" @click="saveTeam(team.id)">
                <span v-if="teamSavingId === team.id" class="btn-spin"></span>
                <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('save')"></svg>
                {{ t('common.save') }}
              </button>
              <button class="btn-action" @click="editingTeam = null">{{ t('common.cancel') }}</button>
            </template>
            <template v-else>
              <span class="drag-handle" :title="t('views.userManage.dragToReorder')">
                <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
                  <circle cx="3" cy="2" r="1.2"/><circle cx="7" cy="2" r="1.2"/>
                  <circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/>
                  <circle cx="3" cy="12" r="1.2"/><circle cx="7" cy="12" r="1.2"/>
                </svg>
              </span>
              <span class="team-dot" :style="{ background: team.color || 'var(--neutral-300)' }"></span>
              <strong class="team-name">{{ team.name }}</strong>
              <span class="team-count">{{ t('views.userManage.members', { count: issueStore.assignees.filter(a => a.teamId === team.id).length }) }}</span>
              <button class="btn-action icon-only" :title="t('common.edit')" :aria-label="t('common.edit')" @click="startEditTeam(team)">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('edit')"></svg>
              </button>
              <button class="btn-action danger icon-only" :title="t('common.delete')" :aria-label="t('common.delete')" :disabled="teamDeletingId === team.id" @click="deleteTeam(team.id)">
                <span v-if="teamDeletingId === team.id" class="btn-spin"></span>
                <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('trash')"></svg>
              </button>
            </template>
          </div>
        </div>
        <form class="team-add-form" @submit.prevent="addTeam">
          <input v-model="newTeamColor" type="color" class="field-color" @input="newTeamColorTouched = true" />
          <input v-model="newTeamName" :placeholder="t('views.userManage.teamNamePlaceholder')" required class="field" @input="onNewTeamNameInput" />
          <button type="submit" class="btn btn-primary" :disabled="addTeamBusy">
            <span v-if="addTeamBusy" class="btn-spin"></span>{{ t('common.add') }}
          </button>
        </form>
      </section>

      <!-- assignee management -->
      <section class="card" :class="{ 'sec-collapsed': isSecCollapsed('members') }">
        <!-- Row 1: title + count chips. The toolbar moved to its own row below (the title row used
             to carry the filters, search and buttons all at once). -->
        <div class="card-title-row um-title-row sec-head">
          <div class="um-title-group">
            <h2 class="card-title sec-toggle" @click="toggleSec('members')">
              <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('user')"></svg>
              {{ t('views.userManage.memberManagement') }}
            <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
            <!-- User counts for the current filter (server-side counts). -->
            <div v-if="usersInit" class="flex items-center flex-wrap gap-2 tabular-nums grow">
              <span class="card-count">{{ t('views.userManage.totalN', { n: userCounts.total }) }}</span>
              <button
                v-if="userCounts.inactive"
                type="button"
                class="role-badge inactive"
                :class="{ selected: filterInactive }"
                :aria-pressed="filterInactive"
                @click="toggleInactiveFilter()"
              >{{ t('views.userManage.inactive') }} {{ userCounts.inactive }}</button>
              <!-- Role chips double as toggle filters. Right-aligned (ml-auto); clicking again clears. -->
              <button
                v-for="r in (['master', 'leader', 'user'] as const)"
                :key="r"
                type="button"
                class="role-badge"
                :class="[r, { selected: filterUserRole === r }, r === 'master' ? 'ml-auto' : '']"
                :aria-pressed="filterUserRole === r"
                @click="toggleRoleFilter(r)"
              >{{ roleLabel(r) }} {{ userCounts[r] }}</button>
            </div>
          </div>
        </div>

        <!-- Row 2 toolbar: left = filters and search, right = actions. -->
        <div class="um-toolbar">
          <div class="um-toolbar-left">
          <div v-if="authStore.isMaster" class="team-dd" @click.stop>
            <button type="button" class="team-dd-btn" @click="teamDdOpen = !teamDdOpen">
              <span v-if="selectedTeam" class="team-dot" :style="{ background: selectedTeam.color || 'var(--neutral-300)' }"></span>
              <span class="team-dd-label">{{ selectedTeam ? selectedTeam.name : t('views.userManage.allTeams') }}</span>
              <svg class="team-dd-chev" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-down')"></svg>
            </button>
            <div v-if="teamDdOpen" class="team-dd-list">
              <button type="button" class="team-dd-item" :class="{ selected: !filterTeamId }" @click="selectTeam('')">{{ t('views.userManage.allTeams') }}</button>
              <button v-for="t in issueStore.teams" :key="t.id" type="button" class="team-dd-item" :class="{ selected: filterTeamId === t.id }" @click="selectTeam(t.id)">
                <span class="team-dot" :style="{ background: t.color || 'var(--neutral-300)' }"></span>
                <span>{{ t.name }}</span>
              </button>
            </div>
          </div>
          <div class="team-dd" @click.stop>
            <button type="button" class="team-dd-btn" @click="projDdOpen = !projDdOpen">
              <span v-if="selectedProject" class="team-dot" :style="{ background: selectedProject.color || 'var(--neutral-300)' }"></span>
              <span class="team-dd-label">{{ selectedProject ? selectedProject.name : t('views.userManage.allProjects') }}</span>
              <svg class="team-dd-chev" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-down')"></svg>
            </button>
            <div v-if="projDdOpen" class="team-dd-list">
              <button type="button" class="team-dd-item" :class="{ selected: !filterProjectId }" @click="selectProject('')">{{ t('views.userManage.allProjects') }}</button>
              <button v-for="p in issueStore.projects" :key="p.id" type="button" class="team-dd-item" :class="{ selected: filterProjectId === p.id }" @click="selectProject(p.id)">
                <span class="team-dot" :style="{ background: p.color || 'var(--neutral-300)' }"></span>
                <span>{{ p.name }}</span>
              </button>
            </div>
          </div>
          <div class="team-dd" @click.stop>
            <button type="button" class="team-dd-btn" @click="actorDdOpen = !actorDdOpen">
              <span class="team-dd-label">{{ t(`views.userManage.actorType.${actorFilter}`) }}</span>
              <svg class="team-dd-chev" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-down')"></svg>
            </button>
            <div v-if="actorDdOpen" class="team-dd-list">
              <button v-for="opt in actorOptions" :key="opt" type="button" class="team-dd-item" :class="{ selected: actorFilter === opt }" @click="selectActor(opt)">{{ t(`views.userManage.actorType.${opt}`) }}</button>
            </div>
          </div>
          <input v-model="assigneeSearch" type="search" :placeholder="t('views.userManage.searchPlaceholder')" class="field field-search" />
          </div>
          <div class="um-toolbar-right">
            <button v-if="authStore.isMaster" type="button" class="btn btn-ghost" @click="openAllAudit">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('clock')"></svg>
              {{ t('views.userManage.allAuditLog') }}
            </button>
            <button v-if="authStore.isMaster" type="button" class="btn btn-ghost" @click="openAddAgent">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="navIcon('agents')"></svg>
              {{ t('views.userManage.agent.add') }}
            </button>
            <button v-if="authStore.isMaster && !isStandalone" type="button" class="btn btn-primary" @click="openAddUser">
              <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('plus')"></svg>
              {{ t('views.userManage.addUser') }}
            </button>
          </div>
        </div>
        <div class="assignee-list">
          <template v-if="usersLoading && filteredAssignees.length === 0">
            <div v-for="i in 5" :key="`sk-um-${i}`" class="assignee-card sk-assignee-card">
              <div class="ac-top" style="display:flex; align-items:center; gap:10px;">
                <Skeleton width="14" height="14" shape="circle" />
                <Skeleton width="160" height="14" />
                <Skeleton width="80" height="12" />
                <Skeleton width="80" height="12" style="margin-left:auto;" />
              </div>
            </div>
          </template>
          <div v-for="a in filteredAssignees" :key="a.id" class="assignee-card" :class="{ editing: editingAssignee === a.id, inactive: a.active === false }">
            <!-- top -->
            <div class="ac-top">
              <template v-if="editingAssignee === a.id">
                <input v-model="editAssigneeData.color" type="color" class="field-color ac-color" />
                <div class="ac-main">
                  <input v-model="editAssigneeData.name" class="ac-field ac-field-name" :placeholder="t('views.userManage.namePlaceholder')" />
                  <ComboSelect
                    v-if="!isAgentUser(a)"
                    class="ac-combo ac-combo-role"
                    :model-value="editAssigneeData.userRole"
                    :disabled="a.id === authStore.currentUser?.userId"
                    :options="userRoleOptions"
                    @update:model-value="setEditUserRole"
                  />
                </div>
                <div class="ac-meta">
                  <ComboSelect
                    v-if="!isAgentUser(a)"
                    v-model="editAssigneeData.teamId"
                    class="ac-combo ac-combo-team"
                    :options="teamOptions"
                  />
                  <span class="ac-meta-id">{{ a.id }}</span>
                </div>
                <div class="ac-actions">
                  <button class="btn-action save" :disabled="assigneeSavingId === a.id" @click="saveAssignee(a.id)">
                    <span v-if="assigneeSavingId === a.id" class="btn-spin"></span>
                    <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('save')"></svg>
                    {{ t('common.save') }}
                  </button>
                  <button class="btn-action" @click="editingAssignee = null">{{ t('common.cancel') }}</button>
                </div>
              </template>
              <template v-else>
                <UserAvatar :id="a.id" :name="a.name" :color="a.color" :team-id="a.teamId" :size="32" />
                <div class="ac-main">
                  <strong>{{ a.name }}</strong>
                  <span v-if="isAgentUser(a)" class="role-badge agent">{{ t('views.userManage.actorType.agent') }}</span>
                  <span v-else class="role-badge" :class="a.userRole || 'user'">{{ roleLabel(a.userRole || 'user') }}</span>
                </div>
                <div class="ac-meta">
                  <template v-if="isAgentUser(a)">
                    <span v-if="a.agentMeta?.vendor" class="ac-meta-item">{{ a.agentMeta.vendor }}<template v-if="a.agentMeta.model"> · {{ a.agentMeta.model }}</template></span>
                    <span v-if="a.agentMeta?.ownerUserId" class="ac-meta-item">{{ t('views.userManage.agentOwner') }}: {{ issueStore.getAssigneeById(a.agentMeta.ownerUserId)?.name || a.agentMeta.ownerUserId }}</span>
                    <span class="ac-meta-item" :class="{ 'ac-meta-warn': tokenCounts[a.id] === 0 }">{{ t('views.userManage.agent.tokenCount', { n: tokenCounts[a.id] ?? 0 }) }}</span>
                  </template>
                  <span v-else class="ac-meta-item">{{ issueStore.getTeamName(a.teamId) || t('views.userManage.teamNone') }}</span>
                  <span v-if="a.createdAt" class="ac-meta-item">{{ formatShortDate(a.createdAt) }}</span>
                  <span v-if="a.lastSeenAt" class="ac-meta-item" :title="`${a.lastSeenEventType || ''} · ${a.lastSeenAt}`">{{ t('views.userManage.lastSeen') }}: {{ formatShortDate(a.lastSeenAt) }}</span>
                  <span class="ac-meta-id">{{ a.id }}</span>
                </div>
                <div class="ac-actions">
                  <!-- An agent has no password, so a master issues its tokens here — nowhere else can. -->
                  <button v-if="authStore.isMaster && isAgentUser(a)" class="btn-action icon-only" :class="{ save: tokenPanelId === a.id }" :title="t('views.userManage.agent.tokens')" :aria-label="t('views.userManage.agent.tokens')" @click="toggleTokenPanel(a.id)">
                    <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('key')"></svg>
                  </button>
                  <button v-if="authStore.isMaster" class="btn-action icon-only" :title="t('views.userManage.auditLog')" :aria-label="t('views.userManage.auditLog')" @click="openUserAudit(a)">
                    <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('clock')"></svg>
                  </button>
                  <button v-if="canEditWorkSchedule && !isAgentUser(a)" class="btn-action icon-only" :title="t('views.userManage.workSchedule')" :aria-label="t('views.userManage.workSchedule')" @click="workScheduleUser = a as any">
                    <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('calendar')"></svg>
                  </button>
                  <button class="btn-action icon-only" :title="t('common.edit')" :aria-label="t('common.edit')" @click="startEditAssignee(a)">
                    <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('edit')"></svg>
                  </button>
                  <button v-if="a.id !== authStore.currentUser?.userId" class="btn-action danger icon-only" :title="t('common.delete')" :aria-label="t('common.delete')" :disabled="assigneeDeletingId === a.id" @click="deleteAssignee(a)">
                    <span v-if="assigneeDeletingId === a.id" class="btn-spin"></span>
                    <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('trash')"></svg>
                  </button>
                </div>
              </template>
            </div>

            <!-- bottom: project + active -->
            <div class="ac-bottom">
              <span class="ac-bottom-label">{{ t('views.userManage.projects') }}</span>
              <template v-if="editingAssignee === a.id">
                <div class="edit-proj-chips">
                  <button v-for="p in issueStore.projects" :key="p.id" type="button" class="proj-toggle" :class="{ active: editAssigneeData.projectIds.includes(p.id) }" @click="toggleEditProject(p.id)">
                    <span class="proj-toggle-dot" :style="{ background: p.color }"></span>{{ p.name }}
                  </button>
                </div>
              </template>
              <template v-else>
                <div class="proj-chips">
                  <!-- An org-wide grant is not a list of ids, so it reads as one chip rather than
                       as "none" — which is what an empty projectIds would otherwise show. -->
                  <span v-if="a.allProjects" class="proj-chip proj-chip-all">{{ t('views.userManage.agent.allProjects') }}</span>
                  <template v-else v-for="pid in (a.projectIds || [])" :key="pid">
                    <span v-if="issueStore.getProjectById(pid)" class="proj-chip" :style="{ background: issueStore.getProjectById(pid)?.color + '16', color: issueStore.getProjectById(pid)?.color }">{{ issueStore.getProjectName(pid) }}</span>
                  </template>
                  <span v-if="!a.allProjects && !(a.projectIds || []).some(pid => issueStore.getProjectById(pid))" class="no-proj">{{ t('views.userManage.none') }}</span>
                </div>
                <div v-if="a.id !== authStore.currentUser?.userId" class="ac-bottom-btns">
                  <!-- Agents have no password (they authenticate with an itk_ token only). -->
                  <button v-if="!isAgentUser(a) && !isStandalone" class="btn-reset-pw" @click="openReset(a)">{{ t('views.userManage.resetPassword') }}</button>
                  <button class="btn-active-toggle" :class="a.active !== false ? 'is-active' : 'is-inactive'" :disabled="assigneeActiveBusyId === a.id" @click="toggleActive(a)">
                    <span v-if="assigneeActiveBusyId === a.id" class="btn-spin"></span>{{ a.active !== false ? t('views.userManage.active') : t('views.userManage.inactive') }}
                  </button>
                </div>
              </template>
            </div>

            <!-- Agent tokens. An agent has no password and can never log in, so this panel is the
                 only place its tokens can be issued or revoked. -->
            <div v-if="tokenPanelId === a.id" class="flex flex-col gap-2 mt-2 pt-3 border-t border-x-0 border-b-0 border-solid border-neutral-100">
              <div v-if="issuedToken" class="flex items-center flex-wrap gap-2 p-3 rounded-md bg-neutral-50 border border-solid border-neutral-200">
                <span class="basis-full text-xs text-neutral-500">{{ t('views.userManage.agent.tokenOnce') }}</span>
                <code class="flex-1 min-w-0 font-mono text-sm text-neutral-900 break-all select-all">{{ issuedToken }}</code>
                <button type="button" class="btn btn-ghost btn-sm shrink-0" @click="copyIssuedToken">{{ issuedCopyDone ? t('views.userManage.inviteCopied') : t('views.userManage.inviteCopy') }}</button>
                <button type="button" class="btn btn-ghost btn-sm shrink-0" @click="issuedToken = ''">{{ t('common.close') }}</button>
              </div>
              <AgentConnectGuide v-if="issuedToken" variant="token" />

              <div v-if="tokensLoading" class="ui-empty">{{ t('common.loading') }}</div>
              <div v-else-if="!agentTokens.length" class="ui-empty">{{ t('views.userManage.agent.tokenEmpty') }}</div>
              <div v-for="tk in agentTokens" :key="tk.id" class="flex items-center flex-wrap gap-x-3 gap-y-1 py-2 px-3 rounded-md bg-neutral-25 border border-solid border-neutral-100">
                <strong class="text-sm text-neutral-800">{{ tk.name || '—' }}</strong>
                <code class="font-mono text-xs text-neutral-500">{{ tk.prefix }}…</code>
                <span class="text-xs" :class="isExpired(tk.expiresAt) ? 'text-danger-dark' : 'text-neutral-500'">
                  {{ t('views.userManage.agent.tokenExpires') }}: {{ tk.expiresAt ? formatShortDate(tk.expiresAt) : t('views.userManage.agent.tokenNoExpiry') }}
                </span>
                <span class="text-xs text-neutral-500">{{ t('views.userManage.agent.tokenLastUsed') }}: {{ tk.lastUsedAt ? formatShortDate(tk.lastUsedAt) : '—' }}</span>
                <span class="flex flex-wrap gap-1">
                  <span v-for="s in tk.scopes" :key="s" class="px-1.5 py-0.5 rounded-sm bg-neutral-100 text-xs text-neutral-600" :title="scopeHint(s)">{{ scopeName(s) }}</span>
                </span>
                <button type="button" class="btn-mini ml-auto" :disabled="tokenBusyId === tk.id" @click="revokeToken(a.id, tk)">
                  <span v-if="tokenBusyId === tk.id" class="btn-spin"></span><svg class="mini-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('trash')"></svg>{{ t('views.userManage.agent.tokenRevoke') }}
                </button>
              </div>

              <form class="flex flex-col gap-2 pt-1" @submit.prevent="issueToken(a.id)">
                <div class="flex items-center gap-2 flex-wrap">
                  <input v-model="newToken.name" class="field field-sm flex-1 min-w-[180px]" :placeholder="t('views.userManage.agent.tokenNamePlaceholder')" autocomplete="off" />
                  <ComboSelect v-model="newToken.expire" class="ac-combo" :options="expireOptions" />
                  <button type="submit" class="btn btn-primary btn-sm shrink-0" :disabled="tokenIssuing">
                    <span v-if="tokenIssuing" class="btn-spin"></span>{{ t('views.userManage.agent.tokenIssue') }}
                  </button>
                </div>
                <div class="flex flex-wrap gap-1">
                  <button v-for="s in scopeCatalog" :key="s" type="button" class="proj-toggle" :class="{ active: newToken.scopes.includes(s) }" :title="scopeHint(s)" @click="toggleScope(newToken.scopes, s)">{{ scopeName(s) }}</button>
                </div>
                <div v-if="tokenError" class="text-xs text-danger-dark">{{ tokenError }}</div>
              </form>
            </div>
          </div>
          <div v-if="usersInit && !usersLoading && !filteredAssignees.length" class="ui-empty">{{ t('views.userManage.noUsers') }}</div>
        </div>
        <div v-if="userTotalPages > 1" class="pager">
          <button type="button" class="btn-mini" :disabled="userPage <= 1 || usersLoading" @click="goUserPage(userPage - 1)"><svg class="mini-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('chevron-left')"></svg>{{ t('common.prev') }}</button>
          <span class="pager-info">{{ userPage }} / {{ userTotalPages }}</span>
          <button type="button" class="btn-mini" :disabled="userPage >= userTotalPages || usersLoading" @click="goUserPage(userPage + 1)">{{ t('common.next') }}<svg class="mini-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('chevron-right')"></svg></button>
        </div>
      </section>

      <!-- member work schedule (IST-65): weekly work days + per-date leave, set by a master/leader/org admin -->
      <BaseModal
        v-if="workScheduleUser"
        width="480px"
        :title="t('views.userManage.workScheduleTitle', { name: workScheduleUser.name })"
        :dirty="!!workScheduleRef?.dirty"
        :closable="!workScheduleRef?.saving"
        @close="workScheduleUser = null"
      >
        <WorkScheduleSettings
          ref="workScheduleRef"
          :member="{ userId: workScheduleUser.id, workWeekdays: workScheduleUser.workWeekdays, workDayOverrides: workScheduleUser.workDayOverrides }"
          @saved="(v) => workScheduleUser && Object.assign(workScheduleUser, v)"
        />
        <template #footer="{ close }">
          <span class="mr-auto text-sm" :class="workScheduleRef?.dirty ? 'text-warning' : 'text-success'" role="status" aria-live="polite">
            <template v-if="workScheduleRef?.dirty && !workScheduleRef?.saving">{{ t('views.userProfile.workSchedule.unsaved') }}</template>
            <template v-else-if="workScheduleRef?.justSaved">{{ t('views.userProfile.workSchedule.saved') }}</template>
          </span>
          <button type="button" class="btn btn-text" :disabled="workScheduleRef?.saving" @click="close()">{{ t('common.cancel') }}</button>
          <button type="button" class="btn btn-primary" :disabled="!workScheduleRef?.dirty || workScheduleRef?.saving" @click="workScheduleRef?.save()">
            <span v-if="workScheduleRef?.saving" class="btn-spin"></span>{{ t('common.save') }}
          </button>
        </template>
      </BaseModal>

      <!-- password reset modal (one modal covers: pick a method, enter, result, copy) -->
      <div v-if="pwReset" class="fixed inset-0 flex justify-center items-center z-[1100] p-8" style="background: rgba(26,29,36,0.55)" @click.self="closeReset">
        <div class="bg-neutral-0 rounded-lg w-full max-w-[440px] flex flex-col overflow-hidden">
          <div class="flex items-center justify-between py-3 px-4 border-b border-x-0 border-t-0 border-solid border-neutral-100" v-drag-handle>
            <h3 class="m-0 text-md font-semibold text-neutral-800">{{ t('views.userManage.resetPasswordTitle') }}</h3>
            <button type="button" class="inline-flex bg-transparent border-none cursor-pointer text-neutral-500 p-1 rounded-md shrink-0 hover:bg-neutral-100" :aria-label="t('common.close')" @click="closeReset">
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
            </button>
          </div>
          <div class="pt-3 px-4 pb-3 flex flex-col gap-4">
            <p class="m-0 text-sm text-neutral-700">{{ t('views.userManage.resetMethodMessage', { name: pwReset.name }) }}</p>

            <div class="flex flex-col gap-1">
              <div class="text-sm font-semibold text-neutral-700">{{ t('views.userManage.resetMethodEmail') }}</div>
              <span class="text-xs text-neutral-500">{{ t('views.userManage.resetEmailHelp') }}</span>
              <button type="button" class="btn btn-primary self-start mt-1" :disabled="!!pwBusy" @click="doSendLink">
                <span v-if="pwBusy === 'link'" class="btn-spin"></span>{{ t('views.userManage.resetSendLinkBtn') }}
              </button>
            </div>

            <div class="h-px bg-neutral-100"></div>

            <div class="flex flex-col gap-1">
              <div class="text-sm font-semibold text-neutral-700">{{ t('views.userManage.resetMethodManual') }}</div>
              <span class="text-xs text-neutral-500">{{ t('views.userManage.resetManualHelp') }}</span>
              <div class="flex items-center gap-2 mt-1">
                <input v-model="pwManualInput" type="text" class="flex-1 min-w-0 px-2.5 py-2 text-sm border border-solid border-neutral-200 rounded-md outline-none focus:border-primary-400" :placeholder="t('views.userManage.resetManualPlaceholder')" autocomplete="off" @keyup.enter="doSetPassword" />
                <button type="button" class="btn btn-primary shrink-0" :disabled="!!pwBusy" @click="doSetPassword">
                  <span v-if="pwBusy === 'manual'" class="btn-spin"></span>{{ t('views.userManage.resetSetBtn') }}
                </button>
              </div>
            </div>

            <div v-if="pwResult" class="flex items-center flex-wrap gap-2 p-3 rounded-md border border-solid" :class="pwResult.kind === 'error' ? 'bg-danger-light border-danger-light text-danger-dark' : 'bg-neutral-50 border-neutral-200'">
              <template v-if="pwResult.kind === 'password' || pwResult.kind === 'devLink'">
                <span class="text-xs text-neutral-500">{{ pwResult.kind === 'devLink' ? t('views.userManage.resetResultLink') : (pwResult.temp ? t('views.userManage.resetResultPw') : t('views.userManage.resetResultPwSet')) }}</span>
                <code class="flex-1 min-w-0 font-mono text-sm text-neutral-900 break-all select-all">{{ pwResult.value }}</code>
                <button type="button" class="btn btn-text shrink-0" @click="copyPw">{{ pwCopyDone ? t('views.userManage.inviteCopied') : t('views.userManage.inviteCopy') }}</button>
              </template>
              <span v-else-if="pwResult.kind === 'linkSent'" class="text-sm">{{ t('views.userManage.resetLinkSent', { email: pwResult.email }) }}</span>
              <span v-else class="text-sm">{{ pwResult.value }}</span>
            </div>
          </div>
          <div class="py-3 px-4 flex justify-end gap-2 bg-neutral-25 border-t border-x-0 border-b-0 border-solid border-neutral-100">
            <button class="btn btn-text" @click="closeReset">{{ t('common.close') }}</button>
          </div>
        </div>
      </div>

      <!-- add user modal -->
      <div v-if="showAddUser" class="modal-overlay add-user-overlay">
        <div class="add-user-modal" @click.stop>
          <div class="add-user-header" v-drag-handle>
            <h3>{{ t('views.userManage.addUserTitle') }}</h3>
            <button type="button" class="modal-close" :aria-label="t('common.close')" @click="closeAddUser">
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
            </button>
          </div>
          <div class="add-user-cols" :class="{ 'has-invite': orgStore.activeSlug }">
            <form class="add-user-form add-user-col" @submit.prevent="createUser">
              <div class="add-user-section-title">{{ t('views.userManage.addUserDirectTitle') }}</div>
              <div class="add-user-name-row">
                <input v-model="addUserData.color" type="color" class="field-color" @input="addUserColorTouched = true" />
                <input v-model="addUserData.name" :placeholder="t('views.userManage.addUserName')" required class="field" autocomplete="off" @input="onAddUserNameInput" />
              </div>
              <input v-model="addUserData.email" type="email" :placeholder="t('views.userManage.addUserEmail')" required class="field" autocomplete="off" />
              <input v-model="addUserData.phoneNumber" :placeholder="t('views.userManage.addUserPhone')" class="field" autocomplete="off" />
              <input v-model="addUserData.password" type="text" :placeholder="t('views.userManage.addUserPassword')" class="field" autocomplete="off" />
              <span class="add-user-help">{{ t('views.userManage.addUserPasswordHelp') }}</span>
              <div class="add-user-actions">
                <button type="button" class="btn-action" @click="closeAddUser">{{ t('common.cancel') }}</button>
                <button type="submit" class="btn btn-primary" :disabled="addUserSaving">
                  <span v-if="addUserSaving" class="btn-spin"></span>{{ t('views.userManage.addUserSubmit') }}
                </button>
              </div>
            </form>

            <div v-if="orgStore.activeSlug" class="add-user-col-divider"></div>

            <div v-if="orgStore.activeSlug && !isStandalone" class="add-user-invite add-user-col">
              <div class="add-user-section-title">{{ t('views.userManage.inviteTitle') }}</div>
              <div class="add-user-invite-link-head">
                <label class="add-user-label">{{ t('views.userManage.inviteLinkLabel') }}</label>
                <button type="button" class="btn-action outlined sm" :disabled="generatingLink" @click="createInviteLink">
                  <span v-if="generatingLink" class="btn-spin"></span>{{ t('views.userManage.inviteCreateLink') }}
                </button>
              </div>
              <div v-if="generatedLink" class="add-user-invite-link">
                <code class="add-user-invite-code">{{ generatedLink }}</code>
                <button type="button" class="btn-action outlined" @click="copyGeneratedLink">{{ genCopyDone ? t('views.userManage.inviteCopied') : t('views.userManage.inviteCopy') }}</button>
              </div>
              <div v-if="generatedLink" class="add-user-existing-hint">{{ t('views.userManage.inviteLinkHint') }}</div>
              <label class="add-user-label">{{ t('views.userManage.inviteEmailsLabel') }}</label>
              <textarea v-model="inviteEmails" class="field add-user-textarea" rows="4" :placeholder="t('views.userManage.inviteEmailsPlaceholder')" autocomplete="off"></textarea>
              <div class="add-user-actions">
                <button type="button" class="btn btn-primary" :disabled="inviteSending" @click="sendInvites">
                  <span v-if="inviteSending" class="btn-spin"></span>{{ t('views.userManage.inviteSend') }}
                </button>
              </div>


              <!-- Search existing users → add to the current org (cross-org membership) -->
              <div class="add-user-existing">
                <label class="add-user-label">{{ t('views.userManage.existingLabel') }}</label>
                <input
                  v-model="existingSearch"
                  type="search"
                  class="field"
                  :placeholder="t('views.userManage.existingPlaceholder')"
                  autocomplete="off"
                />
                <div v-if="existingLoading" class="add-user-existing-hint">{{ t('common.loading') }}</div>
                <div v-else-if="existingSearch.trim() && !existingMatches.length" class="add-user-existing-hint">{{ t('views.userManage.existingNoMatch') }}</div>
                <div v-else-if="existingMatches.length" class="add-user-existing-list">
                  <div v-for="u in existingMatches" :key="u.userId" class="add-user-existing-row">
                    <div class="add-user-existing-info">
                      <strong>{{ u.name || u.userId }}</strong>
                      <span class="add-user-existing-email">{{ u.email || u.userId }}</span>
                    </div>
                    <span v-if="u.alreadyMember" class="add-user-existing-badge">{{ t('views.userManage.existingAdded') }}</span>
                    <button v-else type="button" class="btn-action save" :disabled="existingAddingId === u.userId" @click="addExisting(u)">
                      <span v-if="existingAddingId === u.userId" class="btn-spin"></span>{{ t('views.userManage.existingAdd') }}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- add agent modal (master only) — the app's shared modal shell owns the frame and the
           dismiss contract (ESC / backdrop / X), so this only supplies the body and footer. -->
      <BaseModal
        v-if="showAddAgent"
        width="560px"
        :title="t('views.userManage.agent.addTitle')"
        :closable="!addAgentSaving"
        @close="closeAddAgent"
      >
        <!-- Once created, the token replaces the form rather than resetting it — it is the only
             time the token is shown, so it must not be cleared by a stray keystroke. -->
        <template v-if="createdAgent">
          <p class="mt-0 mb-3 text-sm text-neutral-700">{{ t('views.userManage.agent.createdNotice', { name: createdAgent.name }) }}</p>
          <div class="flex items-center flex-wrap gap-2 p-3 rounded-md bg-neutral-50 border border-solid border-neutral-200">
            <span class="basis-full text-xs text-neutral-500">{{ t('views.userManage.agent.tokenOnce') }}</span>
            <code class="flex-1 min-w-0 font-mono text-sm text-neutral-900 break-all select-all">{{ createdAgent.token }}</code>
            <button type="button" class="btn btn-ghost btn-sm shrink-0" @click="copyCreatedAgentToken">{{ createdCopyDone ? t('views.userManage.inviteCopied') : t('views.userManage.inviteCopy') }}</button>
          </div>
          <AgentConnectGuide variant="token" />
        </template>

        <form v-else id="um-add-agent" @submit.prevent="createAgent">
          <div class="mb-4">
            <label class="block text-sm font-semibold mb-2 text-neutral-700" for="um-agent-name">{{ t('views.userManage.agent.nameLabel') }}</label>
            <input id="um-agent-name" v-model="addAgentData.name" class="field w-full" required :placeholder="t('views.userManage.agent.namePlaceholder')" autocomplete="off" />
          </div>
          <div class="mb-4">
            <span class="block text-sm font-semibold mb-2 text-neutral-700">{{ t('views.userManage.projects') }}</span>
            <label class="flex items-center gap-2 mb-2 text-sm text-neutral-700 cursor-pointer">
              <input v-model="addAgentData.allProjects" type="checkbox" />
              {{ t('views.userManage.agent.allProjects') }}
            </label>
            <div v-if="!addAgentData.allProjects" class="edit-proj-chips">
              <button v-for="p in issueStore.projects" :key="p.id" type="button" class="proj-toggle" :class="{ active: addAgentData.projectIds.includes(p.id) }" @click="toggleScope(addAgentData.projectIds, p.id)">
                <span class="proj-toggle-dot" :style="{ background: p.color }"></span>{{ p.name }}
              </button>
            </div>
            <small class="block mt-2 text-xs text-neutral-500">
              {{ addAgentData.allProjects ? t('views.userManage.agent.allProjectsHelp') : t('views.userManage.agent.projectsHelp') }}
            </small>
          </div>
          <div class="mb-4">
            <span class="block text-sm font-semibold mb-2 text-neutral-700">{{ t('views.userManage.agent.scopesLabel') }}</span>
            <div class="edit-proj-chips">
              <button v-for="s in scopeCatalog" :key="s" type="button" class="proj-toggle" :class="{ active: addAgentData.scopes.includes(s) }" :title="scopeHint(s)" @click="toggleScope(addAgentData.scopes, s)">{{ scopeName(s) }}</button>
            </div>
            <small class="block mt-2 text-xs text-neutral-500">{{ t('views.userManage.agent.scopesHelp') }}</small>
          </div>
          <div class="mb-4">
            <label class="block text-sm font-semibold mb-2 text-neutral-700">{{ t('views.userManage.agent.tokenExpires') }}</label>
            <ComboSelect v-model="addAgentData.expire" class="ac-combo" :options="expireOptions" />
          </div>
          <div v-if="addAgentError" class="mb-2 text-xs text-danger-dark">{{ addAgentError }}</div>
        </form>

        <template #footer="{ close }">
          <template v-if="createdAgent">
            <button type="button" class="btn btn-primary" @click="close()">{{ t('common.close') }}</button>
          </template>
          <template v-else>
            <button type="button" class="btn btn-text" :disabled="addAgentSaving" @click="close()">{{ t('common.cancel') }}</button>
            <button type="submit" form="um-add-agent" class="btn btn-primary" :disabled="addAgentSaving">
              <span v-if="addAgentSaving" class="btn-spin"></span>{{ t('common.create') }}
            </button>
          </template>
        </template>
      </BaseModal>

      <!-- activity history popup (master only) -->
      <div v-if="auditOpen" class="modal-overlay audit-overlay" :style="{ zIndex: auditZ }" @click.self="closeAudit">
        <div class="audit-content">
          <div class="audit-header">
            <h3 class="audit-title">{{ auditTitle }}</h3>
            <div class="audit-header-actions">
              <input v-model="auditQuery" type="search" class="audit-search" :placeholder="t('views.userManage.auditSearch')" />
              <button v-if="auditItems.length" type="button" class="csv-btn" :disabled="auditCsvBusy" @click="csvRangeOpen = true">
                <span v-if="auditCsvBusy" class="btn-spin"></span>
                <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('download')"></svg>
                {{ t('views.orgSettings.csvDownload') }}
              </button>
              <button type="button" class="modal-close" :aria-label="t('common.close')" @click="closeAudit">
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
              </button>
            </div>
          </div>
          <div class="audit-list">
            <div v-if="!auditItems.length && auditLoading" class="ui-empty audit-empty">…</div>
            <div v-else-if="!auditItems.length" class="ui-empty audit-empty">{{ t('views.userManage.auditEmpty') }}</div>
            <div v-else-if="!filteredAuditItems.length" class="ui-empty audit-empty">{{ t('views.userManage.auditNoMatch') }}</div>
            <div v-else class="act-tl">
              <div v-for="ev in filteredAuditItems" :key="ev.eventId" class="act-tl-item">
                <div class="act-tl-icon" :class="eventTone(ev.eventType)">
                  <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="12" height="12" v-html="eventIcon(ev.eventType)"></svg>
                </div>
                <div class="act-tl-body">
                  <div class="act-tl-top">
                    <span class="act-tl-label">{{ eventLabel(ev.eventType) }}</span>
                    <span class="act-tl-time" :title="ev.createdAt" role="button" @click="toggleAuditTime(ev.eventId)">{{ expandedAuditTimes.has(ev.eventId) ? new Date(ev.createdAt).toLocaleString() : activityRelative(ev.createdAt) }}</span>
                  </div>
                  <div class="act-tl-desc">
                    <span class="act-tl-actor">{{ ev.actor && ev.actor.name || ev.userId }}</span><span v-if="ev.meta && ev.meta.name" class="act-tl-target"> · {{ ev.meta.name }}</span><span v-if="ev.meta && ev.meta.email" class="act-tl-target"> · {{ ev.meta.email }}</span><span v-if="ev.meta && ev.meta.invitedBy" class="act-tl-target"> · {{ t('views.userManage.invitedByLabel') }}: {{ inviterName(ev.meta.invitedBy) }}</span><span v-if="ev.ip" class="act-tl-ip"> · {{ ev.ip }}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div v-if="auditNextCursor && !auditQuery.trim()" class="audit-footer">
            <button class="btn btn-ghost" :disabled="auditLoading" @click="loadAudit">
              <span v-if="auditLoading" class="btn-spin"></span>{{ t('views.userManage.auditMore') }}
            </button>
          </div>
        </div>
      </div>

      <!-- Audit log CSV — date range picker -->
      <CsvRangeModal v-if="csvRangeOpen" :busy="auditCsvBusy" @close="csvRangeOpen = false" @confirm="downloadAuditCsv" />
  </div>
</template>

<script setup lang="ts">
import { isStandalone } from '@/utils/standalone'
import AgentConnectGuide from '@/components/AgentConnectGuide.vue'
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useToggleModalDismiss } from '@/composables/useModalDismiss'
import { useI18n } from 'vue-i18n'
import { useIssueStore } from '@/stores/issueStore'
import Skeleton from '@/components/Skeleton.vue'
import WorkScheduleSettings from '@/components/WorkScheduleSettings.vue'
import type { WorkDayOverride } from '@/utils/workCalendar'
import UserAvatar from '@/components/UserAvatar.vue'
import ComboSelect from '@/components/ComboSelect.vue'
import BaseModal from '@/components/BaseModal.vue'
import { get, patch, post, del } from '@/api/client'
import { downloadCsv, CSV_MAX_ROWS, toLocalTimestamp, collectPagedInRange, type CsvRange } from '@/utils/csv'
import { logPiiExport } from '@/utils/privacy'
import CsvRangeModal from '@/components/CsvRangeModal.vue'
import { formatShortDate } from '@/utils/issue'
import { useAuthStore } from '@/stores/authStore'
import { useOrgStore } from '@/stores/orgStore'
import type { Assignee } from '@/types/issue'
import { actionIcon, navIcon } from '@/utils/uiIcons'
import { themePrimaryHex } from '@/utils/themeColor'
import { colorFromSeed } from '@/utils/avatarColor'
import { scopeDescKey, scopeLabelKey } from '@/utils/scopes'
import { useDialog } from '@/stores/dialogStore'
import { useCollapsibleSections } from '@/composables/useCollapsibleSections'

// Sections fold away so a long settings page stays scannable (styles: main.scss).
const { isSecCollapsed, toggleSec } = useCollapsibleSections('user-manage-collapsed')

const { t, te } = useI18n()
const dialog = useDialog()
const issueStore = useIssueStore()
const authStore = useAuthStore()
const orgStore = useOrgStore()

// ── activity history popup (master only) ──
type AuditEvent = { eventId: string; eventType: string; userId: string; actor?: { name?: string | null } | null; meta?: any; ip?: string | null; userAgent?: string | null; createdAt: string }
const auditOpen = ref(false)
const auditMode = ref<'all' | 'user'>('all')
const auditUserId = ref<string>('')
const auditTitle = ref<string>('')
const auditItems = ref<AuditEvent[]>([])
// Clicking the time toggles it to the absolute timestamp.
const expandedAuditTimes = ref<Set<string>>(new Set())
const toggleAuditTime = (id: string) => {
  const s = new Set(expandedAuditTimes.value)
  s.has(id) ? s.delete(id) : s.add(id)
  expandedAuditTimes.value = s
}
// Timeline display helper — same as the profile activity log.
const activityRelative = (ts: string): string => {
  const diff = Math.floor((Date.now() - new Date(ts).getTime()) / 1000)
  if (diff < 60) return t('time.justNow')
  if (diff < 3600) return t('time.minutesAgo', { n: Math.floor(diff / 60) })
  if (diff < 86400) return t('time.hoursAgo', { n: Math.floor(diff / 3600) })
  if (diff < 604800) return t('time.daysAgo', { n: Math.floor(diff / 86400) })
  return formatShortDate(ts)
}
const eventLabel = (eventType: string): string => {
  const key = `views.userProfile.auditLog.${eventType}`
  const label = t(key)
  return label === key ? eventType : label
}
// Resolve an inviter's userId (= email) to a display name. Falls back to the raw value.
const inviterName = (uid: string): string => issueStore.assignees.find(a => a.id === uid)?.name || uid
const eventTone = (eventType: string): string => {
  if (eventType.endsWith('.created') || eventType.endsWith('_create') || eventType === 'user.approved_by_admin') return 'created'
  if (eventType.endsWith('.updated') || eventType.includes('update') || eventType.includes('change') || eventType.endsWith('.upserted')) return 'updated'
  return 'audit'
}
const ACT_ICON = {
  created: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/>',
  updated: '<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z"/>',
  login: '<path d="M15 3h4a2 2 0 012 2v14a2 2 0 01-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/>',
  user: '<path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/>',
}
const eventIcon = (eventType: string): string => {
  if (eventType === 'user.login') return ACT_ICON.login
  const tone = eventTone(eventType)
  if (tone === 'created') return ACT_ICON.created
  if (tone === 'updated') return ACT_ICON.updated
  return ACT_ICON.user
}
const auditNextCursor = ref<string | null>(null)
const auditLoading = ref(false)

// Audit log CSV — pick a date range (CsvRangeModal) and download. Same rules as the activity CSV in
// org settings: server retention never expires, but a single download is capped at CSV_MAX_ROWS and
// we tell the user when the cap is hit.
const auditCsvBusy = ref(false)
const csvRangeOpen = ref(false)

const downloadAuditCsv = async (range: CsvRange) => {
  if (auditCsvBusy.value) return
  auditCsvBusy.value = true
  try {
    const { items, truncated } = await collectPagedInRange<AuditEvent>(
      (cursor) => {
        const params = new URLSearchParams({ limit: '200' })
        if (cursor) params.set('cursor', cursor)
        const path = auditMode.value === 'all'
          ? `/auth/users/audit?${params.toString()}`
          : `/auth/users/${encodeURIComponent(auditUserId.value)}/audit?${params.toString()}`
        return get<{ items: AuditEvent[]; nextCursor: string | null }>(path)
      },
      range,
    )
    // With a search term, download only the filtered results — matching what's on screen.
    const q = auditQuery.value.trim().toLowerCase()
    const filtered = q ? items.filter((ev) => auditMatch(ev, q)) : items
    if (!filtered.length) {
      await dialog.alert({ message: t('views.orgSettings.csvEmpty') })
      return
    }
    // Names, e-mail addresses and IPs — record the reason first; a rejection aborts the download.
    await logPiiExport('user_audit_csv', range.reason, filtered.length, { mode: auditMode.value, userId: auditUserId.value || null })
    const headers = [t('views.orgSettings.csv.time'), t('views.orgSettings.csv.event'), t('views.orgSettings.csv.actor'), t('views.orgSettings.csv.target'), t('views.orgSettings.csv.ip')]
    const rows = filtered.map((ev) => [toLocalTimestamp(ev.createdAt), eventLabel(ev.eventType), (ev.actor && ev.actor.name) || ev.userId, (ev.meta && (ev.meta.name || ev.meta.email)) || '', ev.ip || ''])
    downloadCsv(`activity-${auditMode.value === 'all' ? 'all' : auditUserId.value}-${range.suffix}.csv`, headers, rows)
    csvRangeOpen.value = false
    if (truncated) await dialog.alert({ message: t('views.orgSettings.csvTruncated', { max: CSV_MAX_ROWS }) })
  } catch (e: any) {
    // A rejected reason has to be visible — silently doing nothing reads as a broken button.
    await dialog.alert({ message: e?.message || t('privacy.exportFailed') })
  } finally {
    auditCsvBusy.value = false
  }
}

const closeAudit = () => {
  auditOpen.value = false
  auditItems.value = []
  auditNextCursor.value = null
  auditQuery.value = ''
}
// On the modal stack (IST-8): a popup opened from the history — the PII reason prompt for its CSV,
// say — has to land above it, and a fixed z-index here could not know about that one.
const { zIndex: auditZ } = useToggleModalDismiss(auditOpen, { onClose: closeAudit })

// Search: the server has no eventType/keyword filter, so once there's input we load every remaining
// page and filter on the client by event name, actor, target, email and IP (this is how you find
// rare events such as invitations).
const auditQuery = ref('')
const loadAllAudit = async () => {
  while (auditNextCursor.value) await loadAudit()
}
const auditMatch = (ev: AuditEvent, q: string): boolean => {
  const hay = [
    eventLabel(ev.eventType), ev.eventType,
    ev.actor?.name, ev.userId,
    ev.meta?.name, ev.meta?.email,
    ev.meta?.invitedBy ? inviterName(ev.meta.invitedBy) : '',
    ev.ip,
  ].filter(Boolean).join(' ').toLowerCase()
  return hay.includes(q)
}
const filteredAuditItems = computed(() => {
  const q = auditQuery.value.trim().toLowerCase()
  if (!q) return auditItems.value
  return auditItems.value.filter((ev) => auditMatch(ev, q))
})
watch(auditQuery, (v) => { if (v.trim() && auditNextCursor.value) loadAllAudit() })

const loadAudit = async () => {
  if (auditLoading.value) return
  auditLoading.value = true
  try {
    const params = new URLSearchParams()
    params.set('limit', '100')
    if (auditNextCursor.value) params.set('cursor', auditNextCursor.value)
    const path = auditMode.value === 'all'
      ? `/auth/users/audit?${params.toString()}`
      : `/auth/users/${encodeURIComponent(auditUserId.value)}/audit?${params.toString()}`
    const res = await get<{ items: AuditEvent[]; nextCursor: string | null }>(path)
    auditItems.value.push(...(res.items || []))
    auditNextCursor.value = res.nextCursor || null
  } catch (e) {
    console.error('audit load failed:', e)
  } finally {
    auditLoading.value = false
  }
}

const openAllAudit = () => {
  auditMode.value = 'all'
  auditUserId.value = ''
  auditTitle.value = t('views.userManage.allAuditLog')
  auditItems.value = []
  auditNextCursor.value = null
  auditQuery.value = ''
  auditOpen.value = true
  loadAudit()
}

const openUserAudit = (a: Assignee) => {
  auditMode.value = 'user'
  auditUserId.value = a.id
  auditTitle.value = `${t('views.userManage.auditLog')} — ${a.name || a.id}`
  auditItems.value = []
  auditNextCursor.value = null
  auditQuery.value = ''
  auditOpen.value = true
  loadAudit()
}
const roleLabel = (role: string) => role === 'master' ? t('auth.roles.master') : role === 'leader' ? t('auth.roles.leader') : role === 'agent' ? t('views.userManage.actorType.agent') : t('auth.roles.user')
// Agents (bot accounts) are handled differently from human accounts — no role, team or password.
const isAgentUser = (a: Assignee) => a.actorType === 'agent' || a.actorType === 'device'

const assigneeSearch = ref('')
const filterTeamId = ref('')
const filterProjectId = ref('')
const teamDdOpen = ref(false)
const projDdOpen = ref(false)
type ActorFilter = 'human' | 'agent'
const actorOptions: ActorFilter[] = ['human', 'agent']
const actorFilter = ref<ActorFilter>('human')
const actorDdOpen = ref(false)
const selectActor = (v: ActorFilter) => { actorFilter.value = v; actorDdOpen.value = false }
const selectedTeam = computed(() => issueStore.teams.find(t => t.id === filterTeamId.value) || null)
const selectedProject = computed(() => issueStore.projects.find(p => p.id === filterProjectId.value) || null)
const selectTeam = (id: string) => { filterTeamId.value = id; teamDdOpen.value = false }
const selectProject = (id: string) => { filterProjectId.value = id; projDdOpen.value = false }
const closeFilterDropdowns = () => { teamDdOpen.value = false; projDdOpen.value = false; actorDdOpen.value = false }
onMounted(() => { document.addEventListener('click', closeFilterDropdowns); loadUsers() })
onUnmounted(() => { document.removeEventListener('click', closeFilterDropdowns) })
const myTeamId = computed(() => issueStore.assignees.find(a => a.id === authStore.currentUser?.userId)?.teamId || '')

// ── User list: server-side paging ──
// The shared issueStore.assignees (used app-wide as the full set) stays as it is; only this table
// gets its own paged source. Filtering (search / actorType / team / project / leader scope) and
// sorting (newest joined first) happen on the server.
const pagedUsers = ref<Assignee[]>([])
const userPage = ref(1)
const userPageSize = ref(20)
const userTotalPages = ref(1)
// Card header summary — the server aggregates against the current filter (not per page).
type UserCounts = { total: number; master: number; leader: number; user: number; inactive: number }
const userCounts = ref<UserCounts>({ total: 0, master: 0, leader: 0, user: 0, inactive: 0 })
// Header chips act as toggle filters. Clicking the same chip clears it; role and inactive can be
// combined (AND).
type RoleFilter = '' | 'master' | 'leader' | 'user'
const filterUserRole = ref<RoleFilter>('')
const filterInactive = ref(false)
const toggleRoleFilter = (r: Exclude<RoleFilter, ''>) => {
  filterUserRole.value = filterUserRole.value === r ? '' : r
  userPage.value = 1
  loadUsers()
}
const toggleInactiveFilter = () => {
  filterInactive.value = !filterInactive.value
  userPage.value = 1
  loadUsers()
}
const usersLoading = ref(false)
const usersInit = ref(false)
// Display alias (referenced by the template).
const filteredAssignees = computed(() => pagedUsers.value)

function mapUser(u: any): Assignee {
  return {
    id: u.userId, name: u.name || '', role: '', color: u.color || '#6a748a',
    teamId: u.teamId || '', userRole: u.userRole || 'user', platformRole: u.platformRole || 'platform_user',
    projectIds: u.projectIds || [], allProjects: u.allProjects === true, active: u.approved !== false,
    actorType: (typeof u.userId === 'string' && u.userId.startsWith('DEVICE#')) ? 'device' : (u.actorType === 'agent' || u.actorType === 'device' ? u.actorType : 'human'),
    agentMeta: u.agentMeta || null,
    photoKey: u.photoKey || null, photoUrl: u.photoUrl || null,
    createdAt: u.createdAt || null,
    lastSeenAt: u.lastSeenAt || null, lastSeenEventType: u.lastSeenEventType || null,
    // Number of active (non-archived) memberships — decides whether "delete" means removing them
    // from this org (multiple orgs) or withdrawing the account (single org).
    orgCount: typeof u.orgCount === 'number' ? u.orgCount : 1,
    // Work schedule (IST-65) — edited from the calendar button on the card.
    workWeekdays: Array.isArray(u.workWeekdays) ? u.workWeekdays : undefined,
    workDayOverrides: u.workDayOverrides || {},
  } as Assignee & { orgCount: number; workWeekdays?: number[]; workDayOverrides?: Record<string, WorkDayOverride> }
}

async function loadUsers() {
  usersLoading.value = true
  try {
    const params = new URLSearchParams({ page: String(userPage.value), pageSize: String(userPageSize.value), excludeWithdrawn: 'true' })
    if (orgStore.activeOrgId) params.set('orgId', orgStore.activeOrgId)
    params.set('actorType', actorFilter.value === 'human' ? 'human' : 'agent')
    const q = assigneeSearch.value.trim(); if (q) params.set('keyword', q)
    if (filterTeamId.value) params.set('teamId', filterTeamId.value)
    if (filterProjectId.value) params.set('projectId', filterProjectId.value)
    if (filterUserRole.value) params.set('userRole', filterUserRole.value)
    if (filterInactive.value) params.set('inactiveOnly', 'true')
    // Leader scope: their own team + teamless users; with no team, only themselves (the server
    // applies the same rule).
    if (authStore.isLeader) {
      if (myTeamId.value) params.set('leaderTeamId', myTeamId.value)
      else if (authStore.currentUser?.userId) params.set('selfOnly', authStore.currentUser.userId)
    }
    const data = await get<{ items: any[]; total: number; totalPages: number; page: number; counts?: UserCounts }>(`/auth/users?${params.toString()}`)
    pagedUsers.value = Array.isArray(data?.items) ? data.items.map(mapUser) : []
    userTotalPages.value = data?.totalPages || 1
    // When counts are missing (older API), fall back to total alone so the header doesn't break.
    userCounts.value = data?.counts || { total: data?.total || 0, master: 0, leader: 0, user: 0, inactive: 0 }
    if (userPage.value > userTotalPages.value) userPage.value = userTotalPages.value
    usersInit.value = true
    // Token counts come from a separate master-only endpoint, so they are fetched alongside the
    // agent tab rather than on every visit to this screen.
    if (actorFilter.value === 'agent' && authStore.isMaster) loadAgentMeta()
  } catch {
    pagedUsers.value = []; userTotalPages.value = 1
    userCounts.value = { total: 0, master: 0, leader: 0, user: 0, inactive: 0 }
  } finally {
    usersLoading.value = false
  }
}
function goUserPage(p: number) {
  const np = Math.min(Math.max(1, p), userTotalPages.value)
  if (np === userPage.value) return
  userPage.value = np
  loadUsers()
}
let userSearchTimer: ReturnType<typeof setTimeout> | null = null
watch([actorFilter, filterTeamId, filterProjectId, () => orgStore.activeOrgId], () => { userPage.value = 1; loadUsers() })
watch(assigneeSearch, () => {
  if (userSearchTimer) clearTimeout(userSearchTimer)
  userSearchTimer = setTimeout(() => { userPage.value = 1; loadUsers() }, 300)
})

// ── add user ──
const showAddUser = ref(false)
const addUserSaving = ref(false)
const addUserData = ref({ name: '', email: '', phoneNumber: '', password: '', color: themePrimaryHex() })
const addUserColorTouched = ref(false)
const onAddUserNameInput = () => {
  if (addUserColorTouched.value) return
  addUserData.value.color = addUserData.value.name ? colorFromSeed(addUserData.value.name) : themePrimaryHex()
}
const openAddUser = () => {
  addUserData.value = { name: '', email: '', phoneNumber: '', password: '', color: themePrimaryHex() }
  addUserColorTouched.value = false
  existingSearch.value = ''
  existingMatches.value = []
  showAddUser.value = true
}
const closeAddUser = () => { showAddUser.value = false }
const createUser = async () => {
  if (addUserSaving.value) return
  addUserSaving.value = true
  try {
    // The backend normalizes userId to the email. An admin-created user lands in the current org
    // (activeSlug) as an immediately active member.
    const body: Record<string, string> = {
      name: addUserData.value.name.trim(),
      email: addUserData.value.email.trim(),
      // Never send a guessable '0000' when the password field is empty — the server generates a
      // strong temporary password and returns it once in the response.
      password: addUserData.value.password.trim(),
      orgSlug: orgStore.activeSlug || '',
      color: addUserData.value.color,
    }
    const phone = addUserData.value.phoneNumber.trim()
    if (phone) body.phoneNumber = phone
    const res = await post<{ user?: { tempPassword?: string } }>('/auth/users', body)
    const tempPw = res?.user?.tempPassword
    dialog.alert({ message: tempPw
      ? t('views.userManage.addUserSuccessTempPw', { password: tempPw })
      : t('views.userManage.addUserSuccess') })
    showAddUser.value = false
    await issueStore.loadMeta(); await loadUsers()
  } catch (e: any) {
    dialog.alert({ message: t('views.userManage.addUserFailed', { message: e?.message || '' }) })
  } finally {
    addUserSaving.value = false
  }
}

// ── agents (bot users) + their API tokens ──
// An agent authenticates with an itk_ token and nothing else — no password, no login. That makes a
// master the only one who can mint or revoke its tokens, which is what this whole block is for.
type AgentToken = { id: string; name: string; prefix: string; scopes: string[]; createdAt: string | null; expiresAt: string | null; lastUsedAt: string | null }
type ExpireMode = 'never' | '30d' | '90d' | '1y'

// Scope wording, shared with the consent screens — the same permission reads the same everywhere.
const scopeName = (scope: string) => (te(scopeLabelKey(scope)) ? t(scopeLabelKey(scope)) : scope)
const scopeHint = (scope: string) => {
  const desc = te(scopeDescKey(scope)) ? t(scopeDescKey(scope)) : ''
  return desc ? `${scope} — ${desc}` : scope
}

// The server owns the scope catalog (GET /auth/agents returns it) so this screen can't drift from
// what the backend accepts. These are the values used until that first response lands.
const scopeCatalog = ref<string[]>(['issues:read', 'issues:write', 'issues:delete', 'comments:write', 'webhooks:admin', 'triggers:admin', 'agents:admin', 'config:admin'])
const defaultScopes = ref<string[]>(['issues:read', 'issues:write', 'comments:write'])
/** agent userId → number of issued tokens. Filled from GET /auth/agents, which tallies them server-side. */
const tokenCounts = ref<Record<string, number>>({})
const loadAgentMeta = async () => {
  try {
    const res = await get<{ agents?: Array<{ userId: string; tokenCount?: number }>; scopes?: string[]; defaultScopes?: string[] }>('/auth/agents')
    if (res?.scopes?.length) scopeCatalog.value = res.scopes
    if (res?.defaultScopes?.length) defaultScopes.value = res.defaultScopes
    const counts: Record<string, number> = {}
    for (const a of res?.agents || []) counts[a.userId] = a.tokenCount || 0
    tokenCounts.value = counts
  } catch { /* keep the fallback catalog and whatever counts we had */ }
}

const expireOptions = computed(() => [
  { value: 'never', label: t('views.userManage.agent.expire.never') },
  { value: '30d', label: t('views.userManage.agent.expire.days30') },
  { value: '90d', label: t('views.userManage.agent.expire.days90') },
  { value: '1y', label: t('views.userManage.agent.expire.year1') },
])
const expiresAtFrom = (mode: ExpireMode): string | null => {
  if (mode === 'never') return null
  const days = mode === '30d' ? 30 : mode === '90d' ? 90 : 365
  return new Date(Date.now() + days * 86400_000).toISOString()
}
const isExpired = (iso: string | null): boolean => !!iso && new Date(iso).getTime() < Date.now()
// Toggle in place — used for both scope lists and project id lists.
const toggleScope = (list: string[], value: string) => {
  const i = list.indexOf(value)
  i === -1 ? list.push(value) : list.splice(i, 1)
}

const showAddAgent = ref(false)
const addAgentSaving = ref(false)
const addAgentError = ref('')
const addAgentData = ref({ name: '', projectIds: [] as string[], allProjects: false, scopes: [] as string[], expire: 'never' as ExpireMode })
const createdAgent = ref<{ name: string; token: string } | null>(null)
const createdCopyDone = ref(false)

const openAddAgent = () => {
  addAgentData.value = { name: '', projectIds: [], allProjects: false, scopes: [...defaultScopes.value], expire: 'never' }
  addAgentError.value = ''
  createdAgent.value = null
  createdCopyDone.value = false
  showAddAgent.value = true
  // Refreshed on open rather than on mount, so visiting this screen costs nothing extra. The
  // fallback list above matches the server's, so the first paint is already correct.
  loadAgentMeta()
}
const closeAddAgent = () => { showAddAgent.value = false; createdAgent.value = null }

const createAgent = async () => {
  if (addAgentSaving.value) return
  const name = addAgentData.value.name.trim()
  if (!name) return
  addAgentSaving.value = true
  addAgentError.value = ''
  try {
    const body: Record<string, any> = {
      name,
      projectIds: addAgentData.value.projectIds,
      allProjects: addAgentData.value.allProjects,
      scopes: addAgentData.value.scopes,
      expiresAt: expiresAtFrom(addAgentData.value.expire),
    }
    const res = await post<{ agent: { name?: string }; token: string }>('/auth/agents', body)
    createdAgent.value = { name: res?.agent?.name || name, token: res.token }
    // The new agent only shows up under the agent filter. Switching it fires the filter watcher,
    // which reloads; when it is already 'agent' nothing would fire, so reload here instead.
    if (actorFilter.value === 'agent') await loadUsers()
    else actorFilter.value = 'agent'
  } catch (e: any) {
    addAgentError.value = e?.message || ''
  } finally {
    addAgentSaving.value = false
  }
}
const copyCreatedAgentToken = async () => {
  if (!createdAgent.value) return
  try {
    await navigator.clipboard.writeText(createdAgent.value.token)
    createdCopyDone.value = true
    setTimeout(() => { createdCopyDone.value = false }, 1500)
  } catch { /* clipboard permission denied */ }
}

// ── per-agent token panel (one open at a time) ──
const tokenPanelId = ref('')
const agentTokens = ref<AgentToken[]>([])
const tokensLoading = ref(false)
const tokenError = ref('')
const tokenBusyId = ref('')
const tokenIssuing = ref(false)
const newToken = ref({ name: '', scopes: [] as string[], expire: 'never' as ExpireMode })
const issuedToken = ref('')
const issuedCopyDone = ref(false)

const toggleTokenPanel = async (agentId: string) => {
  if (tokenPanelId.value === agentId) { tokenPanelId.value = ''; return }
  tokenPanelId.value = agentId
  agentTokens.value = []
  tokenError.value = ''
  issuedToken.value = ''
  newToken.value = { name: '', scopes: [...defaultScopes.value], expire: 'never' }
  await loadAgentTokens(agentId)
}
const loadAgentTokens = async (agentId: string) => {
  tokensLoading.value = true
  try {
    const res = await get<{ tokens: AgentToken[]; scopes?: string[]; defaultScopes?: string[] }>(`/auth/agents/${encodeURIComponent(agentId)}/tokens`)
    agentTokens.value = res?.tokens || []
    if (res?.scopes?.length) scopeCatalog.value = res.scopes
    if (res?.defaultScopes?.length) defaultScopes.value = res.defaultScopes
    // The panel just counted them, so the list badge follows without another round trip.
    tokenCounts.value = { ...tokenCounts.value, [agentId]: agentTokens.value.length }
  } catch (e: any) {
    agentTokens.value = []
    tokenError.value = e?.message || ''
  } finally {
    tokensLoading.value = false
  }
}
const issueToken = async (agentId: string) => {
  if (tokenIssuing.value) return
  const name = newToken.value.name.trim()
  if (!name) { tokenError.value = t('views.userManage.agent.tokenNameRequired'); return }
  tokenIssuing.value = true
  tokenError.value = ''
  try {
    const res = await post<{ token: string }>(`/auth/agents/${encodeURIComponent(agentId)}/tokens`, {
      name,
      scopes: newToken.value.scopes,
      expiresAt: expiresAtFrom(newToken.value.expire),
    })
    issuedToken.value = res.token
    issuedCopyDone.value = false
    newToken.value = { name: '', scopes: [...defaultScopes.value], expire: 'never' }
    await loadAgentTokens(agentId)
  } catch (e: any) {
    tokenError.value = e?.message || ''
  } finally {
    tokenIssuing.value = false
  }
}
const revokeToken = async (agentId: string, tk: AgentToken) => {
  const okToRevoke = await dialog.confirm({ message: t('views.userManage.agent.tokenRevokeConfirm', { name: tk.name || tk.prefix }) })
  if (!okToRevoke) return
  tokenBusyId.value = tk.id
  try {
    await del(`/auth/agents/${encodeURIComponent(agentId)}/tokens/${encodeURIComponent(tk.id)}`)
    await loadAgentTokens(agentId)
  } catch (e: any) {
    tokenError.value = e?.message || ''
  } finally {
    tokenBusyId.value = ''
  }
}
const copyIssuedToken = async () => {
  if (!issuedToken.value) return
  try {
    await navigator.clipboard.writeText(issuedToken.value)
    issuedCopyDone.value = true
    setTimeout(() => { issuedCopyDone.value = false }, 1500)
  } catch { /* clipboard permission denied */ }
}

// ── org invite (signup link + bulk email invitations) ──
// The backend mints a shareable invite link carrying a token, which we display for copying.
// The static /<slug>/signup link is retired: without a token it can't get past multi-org signup
// (openSignup=false).
const generatedLink = ref('')
const generatingLink = ref(false)
const genCopyDone = ref(false)
const createInviteLink = async () => {
  if (generatingLink.value || !orgStore.activeSlug) return
  generatingLink.value = true
  try {
    const data = await post<{ link: string }>('/auth/invite-link', { orgSlug: orgStore.activeSlug })
    generatedLink.value = data.link
    genCopyDone.value = false
  } catch (e: any) {
    dialog.alert({ message: e?.message || '' })
  } finally {
    generatingLink.value = false
  }
}
const copyGeneratedLink = async () => {
  if (!generatedLink.value) return
  try {
    await navigator.clipboard.writeText(generatedLink.value)
    genCopyDone.value = true
    setTimeout(() => { genCopyDone.value = false }, 1500)
  } catch { /* ignore clipboard permission denial */ }
}
const inviteEmails = ref('')
const inviteSending = ref(false)
// Invite results — reported once in a result dialog rather than left on screen.
type InviteResult = {
  email: string; ok: boolean; delivered?: boolean
  deliveryReason?: string | null; deliveryError?: string | null
  error?: string; code?: string
}

// Turn the backend's deliveryReason into human-readable text. send-error appends the cause message.
const deliveryReasonText = (r: InviteResult): string => {
  const key = r.deliveryReason || ''
  const known = ['send-error', 'disabled', 'no-template', 'no-recipient', 'dev-fallback']
  const base = known.includes(key)
    ? t(`views.userManage.inviteDeliveryReason.${key}`)
    : t('views.userManage.inviteDeliveryReason.unknown')
  return key === 'send-error' && r.deliveryError ? `${base}: ${r.deliveryError}` : base
}

// Creating an invite (= issuing a token) is not the same as the mail actually going out. The
// summary distinguishes three outcomes:
//   sent          — the mail went out too
//   not delivered — the invite exists but no mail went out (mail disabled / no template / send
//                   error …). If a link is needed, generate one separately with "create invite
//                   link" (the result dialog never carries the link).
//   failed        — the invite itself didn't happen (no such org, validation error, …)
const inviteResultLine = (r: InviteResult): string => {
  if (!r.ok) {
    const reason = r.code ? `${r.error} (${r.code})` : String(r.error || '')
    return t('views.userManage.inviteLineFailed', { email: r.email, reason })
  }
  if (!r.delivered) {
    return t('views.userManage.inviteLineNotDelivered', { email: r.email, reason: deliveryReasonText(r) })
  }
  return t('views.userManage.inviteLineSent', { email: r.email })
}

const sendInvites = async () => {
  if (inviteSending.value) return
  const emails = inviteEmails.value
    .split(/[\n,]/)
    .map(e => e.trim())
    .filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))
  if (!emails.length) { dialog.alert({ message: t('views.userManage.inviteNoEmail') }); return }
  inviteSending.value = true
  try {
    // Catch per email and convert to a result object so a failure never loses its reason.
    const results = await Promise.all(
      emails.map(async (email): Promise<InviteResult> => {
        try {
          const data = await post<{ delivered: boolean; deliveryReason?: string | null; deliveryError?: string | null }>(
            '/auth/invite', { email, orgSlug: orgStore.activeSlug }
          )
          return {
            email, ok: true, delivered: !!data.delivered,
            deliveryReason: data.deliveryReason ?? null, deliveryError: data.deliveryError ?? null,
          }
        } catch (e: any) {
          return { email, ok: false, error: e?.message || t('views.userManage.inviteFailedUnknown'), code: e?.errorCode || '' }
        }
      })
    )
    const sent = results.filter(r => r.ok && r.delivered).length
    const notDelivered = results.filter(r => r.ok && !r.delivered).length
    const failed = results.filter(r => !r.ok).length
    const summary = t('views.userManage.inviteSummary', { sent, notDelivered, failed })
    dialog.alert({ message: `${summary}\n\n${results.map(inviteResultLine).join('\n')}` })
    if (!failed) inviteEmails.value = ''
  } finally {
    inviteSending.value = false
  }
}

// ── Search existing users → add to the current org (cross-org membership) ──
// Server-side search: the input is debounced into /auth/users/search?q= and only the small set of
// matches comes back. (We never pull every user and filter on the client — this stays safe at scale.)
type ExistingUser = { userId: string; name: string; email: string; alreadyMember: boolean }
const existingSearch = ref('')
const existingLoading = ref(false)
const existingAddingId = ref<string | null>(null)
const existingMatches = ref<ExistingUser[]>([])

// The active org's orgId — used for the alreadyMember check and as the add target.
const activeOrgId = computed(() => orgStore.activeOrgId)

let existingSearchSeq = 0
let existingSearchTimer: ReturnType<typeof setTimeout> | null = null
const runExistingSearch = async (q: string) => {
  const seq = ++existingSearchSeq
  existingLoading.value = true
  try {
    const res = await get<any[]>(`/auth/users/search?q=${encodeURIComponent(q)}`)
    if (seq !== existingSearchSeq) return // a later keystroke's result wins
    // alreadyMember comes from the server now: the response no longer carries other people's
    // membership lists for the client to inspect.
    existingMatches.value = (Array.isArray(res) ? res : []).map((u: any) => ({
      userId: u.userId,
      name: u.name || '',
      email: u.email || '',
      alreadyMember: u.alreadyMember === true,
    }))
  } catch (e) {
    if (seq === existingSearchSeq) existingMatches.value = []
    console.error('user search failed:', e)
  } finally {
    if (seq === existingSearchSeq) existingLoading.value = false
  }
}
// Debounce the input (250ms). An empty query clears the results.
watch(existingSearch, (v) => {
  const q = v.trim()
  if (existingSearchTimer) clearTimeout(existingSearchTimer)
  if (!q) { existingSearchSeq++; existingMatches.value = []; existingLoading.value = false; return }
  existingLoading.value = true // show the loading hint during the debounce wait too
  existingSearchTimer = setTimeout(() => runExistingSearch(q), 250)
})

const addExisting = async (u: ExistingUser) => {
  if (existingAddingId.value || !activeOrgId.value) return
  existingAddingId.value = u.userId
  try {
    await post(`/orgs/${activeOrgId.value}/members`, { userId: u.userId })
    // Show "added" right away — mark that search result as a member and refresh assignees.
    const row = existingMatches.value.find(x => x.userId === u.userId)
    if (row) row.alreadyMember = true
    dialog.alert({ message: t('views.userManage.existingAddSuccess', { name: u.name || u.userId }) })
    await issueStore.loadMeta(); await loadUsers()
  } catch (e: any) {
    dialog.alert({ message: t('views.userManage.existingAddFailed', { message: e?.message || '' }) })
  } finally {
    existingAddingId.value = null
  }
}

// ── team drag and drop ──
const teamDragIdx = ref<number | null>(null)
const teamDropIdx = ref<number | null>(null)
const onTeamDragStart = (idx: number, e: DragEvent) => {
  teamDragIdx.value = idx
  if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(idx)) }
}
const onTeamDrop = async (toIdx: number) => {
  const fromIdx = teamDragIdx.value
  if (fromIdx === null || fromIdx === toIdx) { teamDragIdx.value = null; teamDropIdx.value = null; return }
  const arr = [...issueStore.teams]
  const [moved] = arr.splice(fromIdx, 1)
  arr.splice(toIdx, 0, moved!)
  issueStore.teams = arr
  teamDragIdx.value = null
  teamDropIdx.value = null
  await issueStore.saveTeamOrder(arr.map((t, i) => ({ id: t.id, order: i })))
}
const onTeamDragLeave = (idx: number) => { if (teamDropIdx.value === idx) teamDropIdx.value = null }
const onTeamDragEnd = () => { teamDragIdx.value = null; teamDropIdx.value = null }

const newTeamName = ref('')
const newTeamColor = ref(themePrimaryHex())
const newTeamColorTouched = ref(false)
const onNewTeamNameInput = () => {
  if (newTeamColorTouched.value) return
  newTeamColor.value = newTeamName.value ? colorFromSeed(newTeamName.value) : themePrimaryHex()
}
const editingTeam = ref<string | null>(null)
const editTeamData = ref({ name: '', color: '' })
const addTeamBusy = ref(false)
const teamSavingId = ref<string | null>(null)
const teamDeletingId = ref<string | null>(null)
const assigneeSavingId = ref<string | null>(null)
const assigneeDeletingId = ref<string | null>(null)
const assigneeActiveBusyId = ref<string | null>(null)
const addTeam = async () => {
  if (!newTeamName.value || addTeamBusy.value) return
  addTeamBusy.value = true
  try {
    await issueStore.addTeam({ id: `team-${Date.now()}`, name: newTeamName.value, color: newTeamColor.value })
    newTeamName.value = ''; newTeamColor.value = themePrimaryHex(); newTeamColorTouched.value = false
  } finally { addTeamBusy.value = false }
}
const startEditTeam = (t: { id: string; name: string; color?: string }) => { editingTeam.value = t.id; editTeamData.value = { name: t.name, color: t.color || themePrimaryHex() } }
const saveTeam = async (id: string) => {
  if (teamSavingId.value) return
  teamSavingId.value = id
  try { await issueStore.updateTeam(id, editTeamData.value); editingTeam.value = null }
  finally { teamSavingId.value = null }
}
const deleteTeam = async (id: string) => {
  if (teamDeletingId.value) return
  if (!(await dialog.confirm({ message: t('views.userManage.deleteConfirm'), danger: true }))) return
  teamDeletingId.value = id
  try { await issueStore.removeTeam(id) }
  finally { teamDeletingId.value = null }
}

const editingAssignee = ref<string | null>(null)
const editAssigneeData = ref({ name: '', color: '', teamId: '', userRole: 'user' as 'master' | 'leader' | 'user', projectIds: [] as string[] })

// ComboSelect options — role (master/leader/user) + team (none + every team).
const userRoleOptions = computed(() => [
  { value: 'master', label: t('auth.roles.master'), chipTone: 'primary' },
  { value: 'leader', label: t('auth.roles.leader'), chipTone: 'warning' },
  { value: 'user', label: t('auth.roles.user'), chipTone: 'neutral' },
])
const teamOptions = computed(() => [
  { value: '', label: t('views.userManage.teamNone') },
  ...issueStore.teams.map(tm => ({ value: tm.id, label: tm.name, dot: tm.color })),
])
function setEditUserRole(v: string) {
  editAssigneeData.value.userRole = v as 'master' | 'leader' | 'user'
}

const toggleEditProject = (pid: string) => {
  const idx = editAssigneeData.value.projectIds.indexOf(pid)
  if (idx >= 0) editAssigneeData.value.projectIds.splice(idx, 1)
  else editAssigneeData.value.projectIds.push(pid)
}

// Password reset: a single modal covers picking the method, entering it and showing the result
// (including copy) — no chain of dialogs.
const pwReset = ref<{ id: string; name: string } | null>(null)
// IST-65: whose work schedule the calendar modal is editing. Masters, leaders and org admins may.
const workScheduleUser = ref<{ id: string; name: string; workWeekdays?: number[]; workDayOverrides?: Record<string, WorkDayOverride> } | null>(null)
const workScheduleRef = ref<InstanceType<typeof WorkScheduleSettings> | null>(null)
const canEditWorkSchedule = computed(() => authStore.isAdmin || orgStore.isOrgAdmin || authStore.isPlatformAdmin)
const pwManualInput = ref('')
const pwBusy = ref<'' | 'link' | 'manual'>('')
const pwResult = ref<{ kind: 'password' | 'linkSent' | 'devLink' | 'error'; value?: string; email?: string; temp?: boolean } | null>(null)
const pwCopyDone = ref(false)
const toggleActive = async (a: Assignee) => {
  if (assigneeActiveBusyId.value) return
  if (a.active === false) {
    // inactive→active: require team selection first
    if (!a.teamId) {
      dialog.alert({ message: t('views.userManage.assignTeamFirst', { name: a.name }) })
      return
    }
    if (!(await dialog.confirm({ message: t('views.userManage.activateConfirm', { name: a.name }) }))) return
  } else {
    if (!(await dialog.confirm({ message: t('views.userManage.deactivateConfirm', { name: a.name }) }))) return
  }
  assigneeActiveBusyId.value = a.id
  try { await issueStore.toggleAssigneeActive(a.id); await loadUsers() }
  finally { assigneeActiveBusyId.value = null }
}

const openReset = (a: Assignee) => {
  pwReset.value = { id: a.id, name: a.name }
  pwManualInput.value = ''
  pwResult.value = null
  pwBusy.value = ''
  pwCopyDone.value = false
}
const closeReset = () => { pwReset.value = null }

// Method 1: mail a reset link (the user resets it themselves; the admin never sees a plaintext
// password).
const doSendLink = async () => {
  if (!pwReset.value || pwBusy.value) return
  pwBusy.value = 'link'; pwResult.value = null
  try {
    const res: any = await post(`/auth/users/${pwReset.value.id}/reset-link`, {})
    if (res?.delivered) pwResult.value = { kind: 'linkSent', email: res?.to || '' }
    else if (res?.link) pwResult.value = { kind: 'devLink', value: res.link }
    else pwResult.value = { kind: 'error', value: t('views.userManage.resetLinkNotSent') }
  } catch (e: any) {
    pwResult.value = { kind: 'error', value: t('views.userManage.resetLinkFailed', { message: e.message || '' }) }
  } finally { pwBusy.value = '' }
}

// Method 2: type one in (or leave it blank and the server generates a random one) → show the
// resulting password in the modal, ready to copy.
const doSetPassword = async () => {
  if (!pwReset.value || pwBusy.value) return
  pwBusy.value = 'manual'; pwResult.value = null
  try {
    const typed = pwManualInput.value.trim()
    const res: any = await patch(`/auth/users/${pwReset.value.id}/reset-password`, { newPassword: typed })
    // res.tempPassword present = the server generated it (temporary password). Absent = the admin
    // set it explicitly.
    pwResult.value = { kind: 'password', value: res?.tempPassword || typed, temp: !!res?.tempPassword }
  } catch (e: any) {
    pwResult.value = { kind: 'error', value: t('views.userManage.resetPasswordFailed', { message: e.message || '' }) }
  } finally { pwBusy.value = '' }
}

const copyPw = async () => {
  const v = pwResult.value?.value
  if (!v) return
  try {
    await navigator.clipboard.writeText(v)
    pwCopyDone.value = true
    setTimeout(() => { pwCopyDone.value = false }, 1500)
  } catch { /* ignore clipboard permission denial */ }
}

const startEditAssignee = (a: Assignee) => { editingAssignee.value = a.id; editAssigneeData.value = { name: a.name, color: a.color, teamId: a.teamId || '', userRole: a.userRole || 'user', projectIds: [...(a.projectIds || [])] } }
const saveAssignee = async (id: string) => {
  if (assigneeSavingId.value) return
  assigneeSavingId.value = id
  try {
    const data = editAssigneeData.value
    const orgId = orgStore.activeOrgId
    if (orgId) {
      // The role (master/leader/user) lives on the per-org membership — the global role is left
      // alone, so other orgs are unaffected.
      await patch(`/orgs/${orgId}/members/${id}/user-role`, { userRole: data.userRole })
      const { userRole: _omit, ...rest } = data
      await issueStore.updateAssignee(id, rest)
      // Refetch meta so the list picks up the per-org role (getAllUsers overlays per-org roles by
      // orgId).
      await issueStore.loadMeta(true)
    } else {
      // Single tenant (no active org): change the global role as before.
      await issueStore.updateAssignee(id, data)
    }
    editingAssignee.value = null
    await loadUsers()
  } finally { assigneeSavingId.value = null }
}
// Delete = remove from / withdraw out of the current org (archive). No data is deleted — the
// backend preserves the member's footprint. With two or more active memberships the wording is
// "remove from org"; with only the current one it's "withdraw (archive)".
const deleteAssignee = async (a: Assignee) => {
  if (assigneeDeletingId.value) return
  const orgId = orgStore.activeOrgId
  if (!orgId) { await dialog.alert({ message: t('views.userManage.noActiveOrg') }); return }
  const multi = Number((a as any).orgCount ?? 1) > 1
  const ok = await dialog.confirm({
    title: t(multi ? 'views.userManage.removeMemberTitle' : 'views.userManage.withdrawMemberTitle'),
    message: t(multi ? 'views.userManage.removeMemberConfirm' : 'views.userManage.withdrawMemberConfirm', { name: a.name }),
    danger: true,
  })
  if (!ok) return
  assigneeDeletingId.value = a.id
  try {
    await del(`/orgs/${orgId}/members/${encodeURIComponent(a.id)}`)
    await loadUsers()
    await issueStore.refreshMeta()
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('common.deleteFailed', { error: '' }) })
  } finally { assigneeDeletingId.value = null }
}

</script>

<style scoped lang="scss">
.mini-icon { width: 12px; height: 12px; flex-shrink: 0; }
.settings-wrap {
  height: 100%;
  overflow-y: auto;
  padding: var(--space-2) 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

/* .card / .card-title / .card-title-row / .card-title-spacer / .card-title-icon come from the
   global stylesheet (main.scss). Only this view's delta lives below. */
.card { container-type: inline-size; }

.card-title { white-space: nowrap; }

.card-title-row { flex-wrap: wrap; row-gap: var(--space-2); }

/* ── Team Dropdown ── */
.team-dd {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.team-dd-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: 140px;
  height: 32px;
  padding: 0 24px 0 10px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  color: var(--neutral-800);
  font: inherit;
  font-size: var(--text-sm);
  cursor: pointer;
  position: relative;

  &:hover { border-color: var(--neutral-300); }
}

.team-dd-label { flex: 1; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.team-dd-chev { position: absolute; right: 8px; top: 50%; transform: translateY(-50%); opacity: 0.5; }
.team-dot { width: 10px; height: 10px; border-radius: 50%; flex-shrink: 0; }

.team-dd-list {
  position: absolute;
  top: 100%;
  right: 0;
  margin-top: 4px;
  min-width: 140px;
  max-height: 280px;
  overflow-y: auto;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-xl);
  padding: 4px;
  z-index: 200;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.team-dd-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border: none;
  background: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  font: inherit;
  font-size: var(--text-sm);
  color: var(--neutral-700);
  text-align: left;

  &:hover { background: var(--neutral-50); }
  &.selected { background: var(--primary-50); color: var(--primary-700); font-weight: 600; }
}

.field-search {
  width: 200px !important;
  flex: 0 0 200px;
}

/* ── Team List ── */
.team-list { display: flex; flex-direction: column; gap: 4px; margin-bottom: var(--space-4); }

.team-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  min-height: 40px;
  transition: background .1s, opacity .15s;
  cursor: grab;
  border: 2px solid transparent;

  &:hover { background: var(--neutral-25); }
  &:active { cursor: grabbing; }
  &.dragging { opacity: .4; }
  &.drag-over { border-color: var(--primary-400); background: var(--primary-50); }
  &:hover .drag-handle { color: var(--neutral-500); }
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

.team-dot { width: 12px; height: 12px; border-radius: 50%; flex-shrink: 0; }
.team-name { flex: 1; font-size: var(--text-sm); color: var(--neutral-900); }
.team-count { font-size: var(--text-xs); color: var(--neutral-500); font-family: var(--font-mono); }
.team-add-form { display: flex; gap: var(--space-2); align-items: center; padding-top: var(--space-3); border-top: 1px solid var(--neutral-50); }

/* ── Assignee Cards ── */
.assignee-list { display: flex; flex-direction: column; gap: var(--space-3); margin-bottom: var(--space-4); }
.team-empty-msg { padding: var(--space-4) 0; }

/* Title + counts group. Utilities handle the base layout; the @container rules below only set the
   width. */
.um-title-group { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2) var(--space-4); min-width: 0; flex: 1 1 auto; }

/* The title row now carries only the title and counts — with the toolbar on its own row below,
   tighten the bottom margin. */
.um-title-row { margin-bottom: var(--space-2); }

/* Toolbar: filters and search on the left, actions on the right, pushed apart. As it narrows each
   group wraps on its own. */
.um-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-bottom: var(--space-4);
}
.um-toolbar-left { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2); min-width: 0; flex: 1 1 auto; }
.um-toolbar-right { display: flex; align-items: center; gap: var(--space-2); flex: 0 0 auto; }

.assignee-card {
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  padding: var(--space-3) var(--space-4);
  transition: box-shadow .1s;

  &:hover { box-shadow: var(--shadow-sm); }
  &.inactive { opacity: 0.5; }
  &.editing { border-color: var(--primary-200); background: rgba(var(--primary-rgb), 0.03); }
}

.ac-top { display: flex; align-items: center; gap: var(--space-3); }

.ac-main {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;

  strong { font-size: var(--text-sm); color: var(--neutral-900); white-space: nowrap; }
}

.ac-meta { display: flex; align-items: center; gap: var(--space-2); margin-left: auto; }
.ac-meta-item { font-size: var(--text-xs); color: var(--neutral-500); background: var(--neutral-50); padding: 2px 8px; border-radius: var(--radius-full); }
/* No token means the agent cannot authenticate at all — worth spotting from the list. */
.ac-meta-warn { color: var(--danger-dark); background: var(--danger-light); }
.ac-meta-id { font-family: var(--font-mono); font-size: var(--text-xxs); color: var(--neutral-500); background: var(--neutral-50); padding: 2px 8px; border-radius: var(--radius-full); }
.ac-actions { display: flex; gap: var(--space-1); flex-shrink: 0; margin-left: var(--space-3); }

.ac-bottom {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
  padding-top: var(--space-2);
  border-top: 1px solid var(--neutral-50);
}

.ac-bottom-label { font-size: var(--text-xxs); color: var(--neutral-500); font-weight: 500; flex-shrink: 0; }
.ac-bottom-btns { margin-left: auto; display: flex; gap: var(--space-1); flex-shrink: 0; }

/* ── Active Toggle ── */
.btn-active-toggle {
  font-size: var(--text-xxs);
  font-weight: 600;
  padding: 3px 10px;
  border-radius: var(--radius-full);
  border: 1px solid;
  font: inherit;
  font-size: var(--text-xxs);
  font-weight: 600;
  transition: all .1s;
  flex-shrink: 0;

  &.is-active {
    border-color: var(--success-base);
    background: var(--success-light);
    color: var(--success-dark);

    &:hover { background: var(--success-base); color: #fff; }
  }

  &.is-inactive {
    border-color: var(--danger-base);
    background: var(--danger-light);
    color: var(--danger-dark);

    &:hover { background: var(--danger-base); color: #fff; }
  }
}

.btn-reset-pw {
  font-size: var(--text-xxs);
  font-weight: 600;
  padding: 3px 10px;
  border-radius: var(--radius-full);
  border: 1px solid var(--neutral-300);
  background: var(--neutral-0);
  color: var(--neutral-500);
  font: inherit;
  font-size: var(--text-xxs);
  font-weight: 600;
  transition: all .1s;
  flex-shrink: 0;
  cursor: pointer;

  &:hover { border-color: var(--warning-base); background: var(--warning-light); color: var(--warning-dark); }
}

/* ── Inline Edit Fields ── */
.ac-color { width: 32px; height: 32px; flex-shrink: 0; border-radius: 50%; border: 1px solid var(--neutral-200); overflow: hidden; }
/* Round the native color swatch too (it's square by default, so only the border ends up round) */
.ac-color::-webkit-color-swatch-wrapper { padding: 0; }
.ac-color::-webkit-color-swatch { border: none; border-radius: 50%; }
.ac-color::-moz-color-swatch { border: none; border-radius: 50%; }

.ac-field {
  font: inherit;
  font-size: var(--text-sm);
  color: var(--neutral-900);
  padding: 5px 10px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  outline: none;
  min-width: 0;
  height: 32px;
  box-sizing: border-box;

  &:focus { border-color: var(--primary-400); box-shadow: 0 0 0 2px var(--primary-50); }
  &.ac-field-narrow { max-width: 100px; font-size: var(--text-xs); }
  &.ac-field-name { max-width: 80px; }
  &.ac-field-role { max-width: 90px; font-size: var(--text-xs); }
}

/* ComboSelect width — the combo's inner button owns ac-field's border and padding, so only set
   the width here. */
.ac-combo { vertical-align: middle; }
.ac-combo-role { width: 96px; }
.ac-combo-team { width: 120px; }

.ac-edit-label { font-size: var(--text-xs); color: var(--neutral-500); font-weight: 500; flex-shrink: 0; }
.item-name { flex: 1; font-size: var(--text-sm); color: var(--neutral-900); }

.role-badge {
  font-size: var(--text-xxs);
  font-weight: 600;
  padding: 2px 8px;
  border-radius: var(--radius-full);

  &.master { background: var(--primary-50); color: var(--primary-600); }
  &.leader { background: var(--warning-light); color: var(--warning-dark); }
  &.user { background: var(--neutral-50); color: var(--neutral-500); }
  &.platform { background: var(--purple-light); color: var(--purple-dark); }
  /* Bot accounts — a different color family from the human roles (master/leader/user) so they're
     distinguishable at a glance. */
  &.agent { background: var(--info-light); color: var(--info-dark); }
  /* Header chip for inactive (pending approval) counts — one tone darker than 'user'
     (neutral-50) to tell them apart. */
  &.inactive { background: var(--neutral-100); color: var(--neutral-500); }

  /* Header count chips render as buttons — strip the default button chrome and show selection. */
  &:is(button) {
    font: inherit;
    font-size: var(--text-xxs);
    font-weight: 600;
    border: none;
    cursor: pointer;
  }
  &.selected { box-shadow: 0 0 0 2px var(--primary-400); }
}

.btn-action.pa-on { color: var(--purple-dark); background: var(--purple-light); }
// "outline" collided with UnoCSS's outline utility (outline-style:solid), which painted an unwanted
// outline ring over the button. Renamed to "outlined" to sidestep it.
.btn-action.outlined { background: transparent; border: 1px solid var(--neutral-300); color: var(--neutral-700); }
.btn-action.outlined:hover:not(:disabled) { border-color: var(--primary-400); color: var(--primary-600); }
.btn-action.sm { padding: 2px 8px; font-size: var(--text-xs); }

/* Invite link label + create button: same row, button right-aligned */
.add-user-invite-link-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }

.item-count { font-size: var(--text-xs); color: var(--neutral-500); font-family: var(--font-mono); }

.add-section { padding-top: var(--space-4); border-top: 1px solid var(--neutral-50); }
.add-grid { display: flex; flex-direction: column; gap: var(--space-3); }
.add-row { display: flex; gap: var(--space-2); align-items: center; flex-wrap: wrap; }

.field { flex: 1; min-width: 0; }

/* ── Project Chips ── */
.proj-chips { display: flex; gap: 4px; flex-wrap: wrap; }
.proj-chip { font-size: var(--text-xxs); font-weight: 600; padding: 1px 7px; border-radius: var(--radius-full); }
.proj-chip-all { background: var(--primary-50); color: var(--primary-700); font-weight: 600; }
.no-proj { font-size: var(--text-xxs); color: var(--neutral-500); }
.edit-proj-chips { display: flex; gap: 4px; flex-wrap: wrap; width: 100%; }

.proj-toggle {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 10px;
  border-radius: var(--radius-full);
  border: 1px solid var(--neutral-200);
  background: var(--neutral-0);
  font: inherit;
  font-size: var(--text-xs);
  color: var(--neutral-500);
  transition: all .1s;

  &:hover { border-color: var(--neutral-300); }
  &.active { border-color: var(--primary-400); background: var(--primary-50); color: var(--primary-700); font-weight: 600; }
}

.proj-toggle-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }

/* ── Add User Modal ── */
.add-user-overlay {
  background: var(--overlay-modal);
  padding: 0;
}

.add-user-modal {
  background: var(--neutral-0);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xl);
  width: 90%;
  max-width: 760px;
  padding: var(--space-5);
  container-type: inline-size;
}

.add-user-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--space-4);

  h3 { margin: 0; font-family: var(--font-display); font-size: var(--text-md); font-weight: 600; color: var(--neutral-900); }
}

.add-user-form { display: flex; flex-direction: column; gap: var(--space-2); }
.add-user-name-row { display: flex; align-items: center; gap: var(--space-2); }
/* In this vertical form, .field's flex:1 (meant for row forms) would grow along the vertical axis
   and stretch the inputs — stop that */
.add-user-modal .field { flex: 0 0 auto; }
/* The name row is a horizontal flex — the name input fills whatever the color picker leaves.
   At equal specificity the .add-user-modal .field rule above would win by source order, so this
   one is deliberately a step more specific. */
.add-user-modal .add-user-name-row .field { flex: 1 1 auto; min-width: 0; }
.add-user-help { font-size: var(--text-xs); color: var(--neutral-500); margin-top: -4px; }
.add-user-actions { display: flex; gap: var(--space-2); justify-content: flex-end; margin-top: var(--space-1); }

.add-user-invite { display: flex; flex-direction: column; gap: var(--space-2); }
.add-user-section-title { font-size: var(--text-sm); font-weight: 600; color: var(--neutral-700); }
.add-user-label { font-size: var(--text-xs); color: var(--neutral-500); }
.add-user-invite-link { display: flex; align-items: center; gap: var(--space-2); }
.add-user-invite-code {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 6px 10px;
  background: var(--neutral-50);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  font-size: var(--text-xs);
  color: var(--neutral-700);
}
.add-user-textarea { resize: vertical; min-height: 80px; font-family: inherit; }

/* ── Add by searching existing users ── */
.add-user-existing { display: flex; flex-direction: column; gap: var(--space-2); padding-top: var(--space-3); margin-top: var(--space-1); border-top: 1px solid var(--neutral-100); }
.add-user-existing-hint { font-size: var(--text-xs); color: var(--neutral-500); }
.add-user-existing-list { display: flex; flex-direction: column; gap: 4px; max-height: 200px; overflow-y: auto; }
.add-user-existing-row {
  display: flex; align-items: center; gap: var(--space-2);
  padding: 6px 8px; border: 1px solid var(--neutral-100); border-radius: var(--radius-md);
}
.add-user-existing-info { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.add-user-existing-info strong { font-size: var(--text-sm); color: var(--neutral-900); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.add-user-existing-email { font-size: var(--text-xxs); color: var(--neutral-500); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.add-user-existing-badge { font-size: var(--text-xxs); color: var(--success-dark); background: var(--success-light); padding: 2px 8px; border-radius: var(--radius-full); flex-shrink: 0; }

.add-user-cols {
  display: grid;
  grid-template-columns: 1fr;
  gap: var(--space-4);
  align-items: start;

  &.has-invite { grid-template-columns: 1fr 1px 1fr; }
}
.add-user-col { min-width: 0; }
.add-user-col-divider { align-self: stretch; width: 1px; background: var(--neutral-200); }

@container (max-width: 560px) {
  .add-user-cols.has-invite { grid-template-columns: 1fr; }
  .add-user-col-divider { width: auto; height: 1px; }
}

/* ── Responsive ── */
/* The title and toolbar already sit on separate rows, so no width-based splitting is needed. As it
   narrows, only the toolbar's own contents fold. */
/* narrow: dropdowns wrap and search expands */
@container (max-width: 760px) {
  .um-toolbar { align-items: flex-start; }

  .team-dd {
    flex: 0 0 auto;
  }

  .field-search {
    width: auto !important;
    flex: 1 1 160px !important;
    min-width: 120px;
  }
}

/* very narrow: the left and right groups each take a full row, and the three dropdowns split it
   evenly */
@container (max-width: 560px) {
  .um-toolbar-left,
  .um-toolbar-right { flex: 1 1 100%; }
  .um-toolbar-right { justify-content: flex-end; }

  .team-dd {
    flex: 1 1 0;
    min-width: 0;
  }

  .team-dd-btn {
    width: 100%;
  }

  .field-search {
    width: 100% !important;
    flex: 1 1 100% !important;
  }
}

/* assignee card: narrow — wrap ac-top and stack meta/actions */
@container (max-width: 640px) {
  .ac-top {
    flex-wrap: wrap;
    align-items: flex-start;
    row-gap: var(--space-2);
  }

  .ac-main {
    flex: 1 1 0;
    min-width: 0;
  }

  .ac-meta {
    margin-left: 0;
    width: 100%;
    flex-wrap: wrap;
  }

  .ac-actions {
    width: 100%;
    justify-content: flex-end;
    margin-left: 0;
  }
}

/* assignee card: very narrow — stack fields vertically in edit mode */
@container (max-width: 480px) {
  .ac-top {
    row-gap: var(--space-2);
  }

  .ac-main {
    width: 100%;
    flex-wrap: wrap;
  }

  .ac-field-name,
  .ac-field-role,
  .ac-combo-role {
    flex: 1 1 100%;
    max-width: 100%;
    width: auto;
  }

  .ac-bottom {
    flex-wrap: wrap;
    row-gap: var(--space-2);
  }

  .ac-bottom-btns {
    margin-left: 0;
    width: 100%;
    flex-wrap: wrap;
  }
}

/* ── activity history popup ── */
.audit-content {
  background: var(--neutral-0);
  border-radius: var(--radius-lg);
  border: 1px solid var(--neutral-100);
  box-shadow: var(--shadow-xl);
  width: 100%; max-width: 520px; max-height: 80vh;
  display: flex; flex-direction: column; overflow: hidden;
}
.audit-header {
  display: flex; align-items: center; justify-content: space-between;
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--neutral-100);
}
.audit-title { font-size: var(--text-md); font-weight: 600; color: var(--neutral-800); margin: 0; }
.audit-header-actions { display: flex; align-items: center; gap: var(--space-2); }
.audit-search {
  height: 28px;
  padding: 0 var(--space-2);
  font: inherit;
  font-size: var(--text-xs);
  color: var(--neutral-800);
  background: var(--neutral-50);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  outline: none;
  min-width: 180px;

  &:focus { border-color: var(--primary-400); background: var(--neutral-0); }
}
.csv-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-600);
  background: var(--neutral-0);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  cursor: pointer;
  white-space: nowrap;
  &:hover:not(:disabled) { background: var(--neutral-50); color: var(--neutral-800); border-color: var(--neutral-300); }
  &:disabled { opacity: 0.6; cursor: default; }
}
.audit-list { flex: 1; overflow-y: auto; padding: var(--space-2); display: flex; flex-direction: column; gap: 4px; min-height: 200px; }
.audit-empty { padding: var(--space-5); }
.audit-row {
  display: grid;
  grid-template-columns: 140px 160px 200px 120px 1fr;
  gap: var(--space-2);
  padding: 6px 10px;
  font-size: var(--text-xs);
  border-bottom: 1px solid var(--neutral-50);
  align-items: center;
}
.audit-row:hover { background: var(--neutral-25); }
.audit-time { font-family: var(--font-mono); color: var(--neutral-500); white-space: nowrap; cursor: pointer; }
.audit-time:hover { color: var(--neutral-700); text-decoration: underline; }
.audit-user { color: var(--neutral-800); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.audit-type { color: var(--primary-700); font-weight: 500; }
.audit-ip { font-family: var(--font-mono); color: var(--neutral-500); white-space: nowrap; }
.audit-ua { color: var(--neutral-500); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* Same timeline style as the profile activity log */
.act-tl { display: flex; flex-direction: column; width: 100%; }
.act-tl-item {
  display: flex;
  gap: var(--space-2);
  padding: var(--space-2) 0;
  position: relative;
  & + & { border-top: 1px solid var(--neutral-50); }
  &:not(:last-child)::before {
    content: '';
    position: absolute;
    left: 11px;
    top: 32px;
    bottom: -4px;
    width: 1px;
    background: var(--neutral-100);
  }
}
.act-tl-icon {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: var(--neutral-100);
  color: var(--neutral-500);
  &.created { background: var(--success-light); color: var(--success-base); }
  &.updated { background: var(--primary-50); color: var(--primary-500); }
}
.act-tl-body { flex: 1; min-width: 0; }
.act-tl-top { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
.act-tl-label { font-size: var(--text-sm); font-weight: 600; color: var(--neutral-800); }
.act-tl-time { font-size: var(--text-xs); color: var(--neutral-500); flex-shrink: 0; cursor: pointer; }
.act-tl-time:hover { color: var(--neutral-600); text-decoration: underline; }
.act-tl-desc { font-size: var(--text-xs); color: var(--neutral-600); margin-top: 1px; word-break: break-word; }
.act-tl-actor { font-weight: 600; color: var(--neutral-700); }
.act-tl-target { color: var(--neutral-500); }
.act-tl-ip { font-family: var(--font-mono); color: var(--neutral-500); }
.audit-footer { padding: var(--space-2) var(--space-4) var(--space-3); display: flex; justify-content: center; border-top: 1px solid var(--neutral-100); }

@media (max-width: 768px) {
  .audit-row { grid-template-columns: 1fr; gap: 2px; padding: 8px 10px; }
}
</style>
