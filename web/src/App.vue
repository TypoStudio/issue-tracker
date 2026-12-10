<template>
  <!-- Global loading progress bar -->
  <div v-if="pendingRequests > 0" class="top-progress" aria-hidden="true">
    <div class="top-progress-bar"></div>
  </div>

  <!-- Auth pages (no sidebar) -->
  <RouterView v-if="isAuthPage" />

  <!-- App shell -->
  <div v-else-if="appReady" class="shell" :style="{ '--noti-panel-left': notiPanelLeft }">
    <!-- Mobile sidebar overlay -->
    <div v-if="sidebarMode === 'open'" class="sidebar-overlay mobile-only" @click="closeSidebar"></div>
    <aside class="sidebar" :class="['sidebar-' + sidebarMode]">
      <!-- Collapse/expand lives in the sidebar on desktop; the header keeps its own copy for
           mobile, where the sidebar is off-canvas and this button is unreachable. -->
      <div class="sidebar-top">
        <button class="sidebar-toggle-btn sidebar-inline-toggle" :title="sidebarMode === 'open' ? $t('app.toggleSidebarOpen') : $t('app.toggleSidebarCollapsed')" v-tip="sidebarMode === 'collapsed' ? $t('app.toggleSidebarCollapsed') : ''" @click="cycleSidebar">
          <svg v-if="sidebarMode === 'open'" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="20" height="20" v-html="actionIcon('sidebar-collapse')"></svg>
          <svg v-else fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="20" height="20" v-html="actionIcon('sidebar-expand')"></svg>
        </button>
        <!-- Anonymous (public) view: keep a plain search form scoped to the public project instead
             of the palette. -->
        <form v-if="issueStore.readOnly" class="sidebar-search" :title="$t('app.sidebarSearch')" @submit.prevent="submitSidebarSearch">
          <button v-if="sidebarMode === 'collapsed'" type="button" class="sidebar-search-btn" v-tip="$t('app.sidebarSearch')" @click="onSidebarSearchClick" :aria-label="$t('app.sidebarSearch')">
            <svg class="sidebar-search-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('search')"></svg>
          </button>
          <template v-else>
            <svg class="sidebar-search-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('search')"></svg>
            <input ref="sidebarSearchInput" v-model="sidebarSearch" class="sidebar-search-input" type="search" :placeholder="$t('issue.searchPlaceholder')" @focus="onSidebarSearchFocus" />
          </template>
        </form>
        <!-- Signed-in users: trigger the global command palette (Cmd/Ctrl+K) instead of a search input -->
        <div v-else-if="authStore.currentUser" class="sidebar-search" :class="{ 'has-agent-alert': agentNotify.paletteAlert }">
          <button v-if="sidebarMode === 'collapsed'" type="button" class="sidebar-search-btn" v-tip="$t('palette.trigger')" @click="openPaletteInSearchMode" :aria-label="$t('palette.trigger')">
            <svg class="sidebar-search-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('search')"></svg>
          </button>
          <template v-else>
            <svg class="sidebar-search-icon" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('search')"></svg>
            <button type="button" class="sidebar-search-input sidebar-search-trigger" @focus="onPaletteTriggerFocus" @click="openPaletteInSearchMode">
              <span class="sidebar-search-trigger-label">{{ $t('palette.trigger') }}</span>
              <kbd class="sidebar-search-kbd">{{ paletteHint }}</kbd>
            </button>
          </template>
        </div>
      </div>
      <div v-if="authStore.currentUser" class="sidebar-user-bar">
        <UserAvatar class="sidebar-user-avatar sidebar-user-clickable" :id="authStore.currentUser.userId" :name="orgStore.activeUserDisplayName || authStore.currentUser.name" :color="orgStore.activeUserColor || undefined" :photo-url="orgStore.activeUserAvatarUrl ?? undefined" :size="sidebarMode == 'collapsed' ? 32 : 40" radius="var(--radius-xl)" :gradient="true" @click="goToMyProfile" />
        <div class="sidebar-user-info sidebar-user-clickable" @click="goToMyProfile">
          <span class="sidebar-user-name">{{
            orgStore.activeUserDisplayName || authStore.currentUser.name
            }}</span>
          <span v-if="orgStore.activeOrgName" class="sidebar-user-org-line">
            <span
              v-if="orgStore.activeMembership"
              class="sidebar-user-org-avatar"
              :style="{ backgroundColor: activeOrgAvatarUrl ? 'transparent' : activeOrgAvatarColor }"
            >
              <img v-if="activeOrgAvatarUrl" :src="activeOrgAvatarUrl" alt="" />
              <template v-else>{{ activeOrgInitial }}</template>
            </span>
            <span class="sidebar-user-org-name">{{ orgStore.activeOrgName }}</span>
          </span>
          <span class="sidebar-user-role">{{ $t(`auth.roles.${sidebarRole}`) }}</span>
        </div>
        <button class="sidebar-noti-btn" @click="toggleNotiPanel" title="Inbox">
          <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon(notiStore.unreadCount > 0 ? 'envelope-closed' : 'envelope-open')"></svg>
          <span v-if="notiStore.unreadCount > 0" class="noti-badge">{{
            notiStore.unreadCount > 99 ? "99+" : notiStore.unreadCount
            }}</span>
        </button>
        <button v-if="isTauriEnv && !isStandalone" class="sidebar-logout" @click="logout" :title="$t('auth.actions.logout')">
          <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('logout')"></svg>
        </button>
        <div v-else-if="!isStandalone" ref="accountMenuRef" class="sidebar-account-menu">
          <button class="sidebar-logout" @click="accountMenuOpen = !accountMenuOpen" :title="$t('auth.actions.menu')" :aria-expanded="accountMenuOpen">
            <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('logout')"></svg>
          </button>
          <div v-if="accountMenuOpen" class="sidebar-account-menu-list" role="menu">
            <button role="menuitem" @click="openOtherAccount">{{ $t('auth.actions.openOtherAccount') }}</button>
            <button role="menuitem" @click="accountMenuOpen = false; logout()">{{ $t('auth.actions.logout') }}</button>
            <p v-if="isSeparateSession" class="sidebar-account-menu-note">{{ $t('auth.actions.separateSessionNote') }}</p>
          </div>
        </div>
      </div>

      <!-- Anonymous (public) view: show the org avatar and name instead of the user -->
      <div v-else-if="issueStore.readOnly" class="sidebar-user-bar">
        <span class="sidebar-public-avatar" :class="{ collapsed: sidebarMode === 'collapsed' }" :style="{ backgroundColor: publicOrgAvatarUrl ? 'transparent' : publicOrgColor }">
          <img v-if="publicOrgAvatarUrl" :src="publicOrgAvatarUrl" alt="" />
          <template v-else>{{ publicOrgInitial }}</template>
        </span>
        <div class="sidebar-user-info">
          <span class="sidebar-user-name">{{ issueStore.publicOrg?.name || $t('app.title') }}</span>
          <span class="sidebar-user-role">{{ $t('app.publicReadonly') }}</span>
        </div>
      </div>

      <div class="sidebar-stack" :class="{ 'is-settings': isSettingsStack }">
        <div class="sidebar-stack-main" :aria-hidden="isSettingsStack ? 'true' : 'false'">
          <div v-if="authStore.currentUser" class="sidebar-section sidebar-my-shortcut">
            <button class="sidebar-new-issue-btn" @click="onGlobalCreate" :title="$t('views.issueListView.newIssue')" v-tip="$t('views.issueListView.newIssue')">
              <svg fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('plus')"></svg>
            </button>
            <RouterLink :to="{
              path: withSlug('/issues'),
              query: { assignee: authStore.currentUser.userId, due: '1' },
            }" v-tip="$t('common.due')" class="sidebar-nav-item" active-class="active">
              <svg class="nav-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('calendar')"></svg>
              <span class="my-shortcut-label">{{ myDueSoonCount }}/{{ myOverdueCount }}</span>
            </RouterLink>
            <RouterLink :to="{
              path: withSlug('/issues'),
              query: {
                assignee: authStore.currentUser.userId,
                statusCat: 'todo',
              },
            }" v-tip="$t('app.myTodo')" class="sidebar-nav-item" active-class="active">
              <svg class="nav-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('my-todo')"></svg>
              <span class="my-shortcut-label">{{ myTodoCount }}</span>
            </RouterLink>
            <RouterLink :to="{
              path: withSlug('/issues'),
              query: {
                assignee: authStore.currentUser.userId,
                statusCat: 'doing',
              },
            }" v-tip="$t('app.myInProgress')" class="sidebar-nav-item" active-class="active">
              <svg class="nav-icon" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" v-html="navIcon('my-in-progress')"></svg>
              <span class="my-shortcut-label">{{ myInProgressCount }}</span>
            </RouterLink>
          </div>

          <!-- Only this block scrolls; the shortcuts above and the settings entry below stay pinned. -->
          <div class="sidebar-stack-scroll">
            <div v-if="navRendered.length" class="sidebar-section">
              <div class="sidebar-section-label">{{ $t("app.navigation") }}</div>
              <nav class="sidebar-nav">
                <template v-for="item in navRendered" :key="item.key">
                  <!-- An org folder: a submenu that opens in place. -->
                  <button v-if="item.children" type="button" class="sidebar-nav-item nav-folder-btn" :class="{ open: isFolderOpen(item) }" :title="navLabel(item)" v-tip="sidebarMode === 'collapsed' ? navLabel(item) : ''" @click="toggleFolder(item.key)">
                    <svg class="nav-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navItemIcon(item)"></svg>
                    <span>{{ navLabel(item) }}</span>
                    <svg class="nav-folder-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('chevron-down')"></svg>
                  </button>
                  <!-- An org custom link to an external address opens as a plain anchor; an in-app path stays a RouterLink. -->
                  <a v-else-if="item.href" :href="item.href" :target="item.newTab ? '_blank' : undefined" :data-link-target="item.newTab ? 'tab' : undefined" rel="noopener" :title="navLabel(item)" v-tip="sidebarMode === 'collapsed' ? navLabel(item) : ''" class="sidebar-nav-item" :class="{ 'nav-sub-item': item.sub }">
                    <svg class="nav-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navItemIcon(item)"></svg>
                    <span>{{ navLabel(item) }}</span>
                    <svg v-if="item.newTab" class="nav-external-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('external-link')"></svg>
                  </a>
                  <RouterLink v-else :to="item.to!" :title="navLabel(item)" v-tip="sidebarMode === 'collapsed' ? navLabel(item) : ''" class="sidebar-nav-item" :class="{ active: item.name ? route.name === item.name : route.path === item.to, 'nav-sub-item': item.sub }">
                    <svg class="nav-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navItemIcon(item)"></svg>
                    <span>{{ navLabel(item) }}</span>
                    <!-- Sessions waiting on this user: 응답 필요 + 확인 필요 (IST-115-1). Not a span, so the
                         collapsed sidebar, which hides every label span, still shows it. -->
                    <b v-if="item.key === 'agents' && agentAttention > 0" class="nav-attention" :title="$t('agent.board.attentionHint')">{{ agentAttention }}</b>
                  </RouterLink>
                </template>
              </nav>
            </div>

            <!-- Org plugins (IST-60): the plugin pages I am audience of. Hidden when there is nothing
                 to show. -->
            <div v-if="showPluginSection" class="sidebar-section">
              <div class="sidebar-section-label">{{ $t("app.plugins") }}</div>
              <nav class="sidebar-nav">
                <template v-for="pl in pluginStore.menus" :key="pl.id">
                  <RouterLink v-for="pg in pl.pages" :key="`${pl.id}/${pg.key}`" :to="withSlug(`/p/${encodeURIComponent(pl.id)}/${encodeURIComponent(pg.key)}`)" :title="`${pl.name} · ${pg.title}`" v-tip="sidebarMode === 'collapsed' ? `${pl.name} · ${pg.title}` : ''" class="sidebar-nav-item" :class="{ active: route.name === 'plugin-page' && route.params.pluginId === pl.id && route.params.pageKey === pg.key }">
                    <svg class="nav-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('puzzle')"></svg>
                    <span>{{ pg.title }}</span>
                  </RouterLink>
                </template>
              </nav>
            </div>

            <div v-if="authStore.isLoggedIn || issueStore.readOnly" class="sidebar-section">
              <div class="sidebar-section-label">
                {{ $t("app.projects") }}
                <span v-if="issueStore.isMasterUser" class="scope-toggle">
                  <button type="button" class="scope-btn" :class="{ active: issueStore.projectScope === 'mine' }" @click="issueStore.projectScope = 'mine'">
                    {{ $t("app.myProjects") }}
                  </button>
                  <button type="button" class="scope-btn" :class="{ active: issueStore.projectScope === 'all' }" @click="issueStore.projectScope = 'all'">
                    {{ $t("app.allProjects") }}
                  </button>
                </span>
              </div>
              <div class="sidebar-projects">
                <!-- Docs mode: the org space is a space too, and sits above the project spaces.
                     (The all-spaces list lives in the header picker, as the issue list's "all" tab does.) -->
                <RouterLink v-if="isDocsMode && !issueStore.readOnly" :to="{ path: withSlug('/docs/org') }" :title="`${$t('views.docs.orgSpace')} (${orgSpaceCount})`" v-tip="sidebarMode === 'collapsed' ? `${$t('views.docs.orgSpace')} (${orgSpaceCount})` : ''
                " class="sidebar-project" :class="{ active: docsActiveSpace === 'org' }">
                  <svg class="project-globe" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('buildings')"></svg>
                  <span class="project-label">{{ $t("views.docs.orgSpace") }}</span>
                  <span class="project-count">{{ orgSpaceCount }}</span>
                </RouterLink>
                <RouterLink v-for="proj in projectStats" :key="proj.id" :to="projectLink(proj)" :title="`${proj.name} (${proj.count})`" v-tip="sidebarMode === 'collapsed' ? `${proj.name} (${proj.count})` : ''
                " class="sidebar-project" :class="{ active: isProjectActive(proj) }">
                  <svg v-if="proj.confidential" class="project-globe" :style="{ color: proj.color }" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('lock')"></svg>
                  <svg v-else-if="proj.template === 'crm'" class="project-globe" :style="{ color: proj.color }" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('crm')"></svg>
                  <svg v-else-if="proj.prefix === 'GUIDE' || proj.name === '시작하기'" class="project-globe" :style="{ color: proj.color }" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('rocket')"></svg>
                  <svg v-else-if="proj.isPublicReadable" class="project-globe" :style="{ color: proj.color }" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('globe')"></svg>
                  <span v-else class="project-dot" :style="{ background: proj.color }"></span>
                  <span class="project-label">{{ proj.name }}</span>
                  <button v-if="canOpenGitGraph && proj.template !== 'crm' && gitGraphStore.readyPrefixes.has(proj.prefix)" type="button" class="project-git-btn" :title="$t('agent.gitGraph.openTitle')" :aria-label="$t('agent.gitGraph.openTitle')" @click.prevent.stop="gitGraphStore.open(proj.prefix)">
                    <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('git-branch')"></svg>
                  </button>
                  <span v-if="!issueStore.readOnly" class="project-count">{{ proj.count }}</span>
                </RouterLink>
                <div v-if="projectStats.length === 0" class="sidebar-projects-empty">{{ $t("app.noProjects") }}</div>
              </div>
            </div>

            <div class="sidebar-spacer" aria-hidden="true"></div>

            <AgentActivityPanel v-if="authStore.isLoggedIn" />

            <!-- Anonymous (public) view: prompt to sign in -->
            <div v-if="!authStore.isLoggedIn && !isStandalone" class="sidebar-section">
              <RouterLink to="/login" class="sidebar-nav-item" active-class="active">
                <svg class="nav-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('logout')"></svg>
                <span>{{ $t('auth.login.submit') }}</span>
              </RouterLink>
            </div>
          </div>

          <!-- Shown to non-admins too when something behind it is theirs — the desktop shell's
               local-agent settings, or the relay app's in a browser — but only once signed in: an
               anonymous public view has nothing behind it. See `canOpenSettings`. -->
          <div v-if="canOpenSettings" class="settings-section settings-entry">
            <button type="button" :title="$t('app.settings')" v-tip="sidebarMode === 'collapsed' ? $t('app.settings') : ''" class="sidebar-nav-item sidebar-settings-entry-btn" @click="openSettingsStack">
              <svg class="nav-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('settings')"></svg>
              <span>{{ $t("app.settings") }}</span>
              <svg class="settings-entry-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('chevron-right')"></svg>
            </button>
          </div>
        </div>
        <SidebarSettingsPanel :active="isSettingsStack" :inert="!isSettingsStack || undefined" :aria-hidden="!isSettingsStack ? 'true' : 'false'" @back="closeSettingsStack" />
      </div>

      <div class="sidebar-version">
        <div class="sidebar-version-row">
          <span>© {{ copyrightYear }} TypoStudio</span>
          <span>v{{ appVersion }}</span>
          <a v-if="deployLogUrl" :href="deployLogUrl" target="_blank" rel="noopener" class="sidebar-deploy-link" :title="$t('app.deployHistory')" @click="onDeployLinkClick">
            {{ $t("app.deployHistory") }}
            <span v-if="hasNewDeploy" class="sidebar-deploy-badge">NEW</span>
          </a>
        </div>
        <div class="sidebar-version-row">
          <!-- A path, not the route name: a named route inherits its required params from the current
               location, so on a route that carries no orgSlug (/oauth/authorize, /oauth/device) the
               resolve throws "Missing required param" inside RouterLink's setup and takes the whole
               shell down with it. The static redirect fills the active slug in. -->
          <RouterLink v-if="!isStandalone" class="sidebar-deploy-link" to="/downloads" :title="$t('pages.downloads.title')">
            {{ $t("pages.downloads.title") }}
          </RouterLink>
          <RouterLink to="/terms" class="sidebar-deploy-link">{{ $t("auth.login.terms") }}</RouterLink>
          <RouterLink to="/privacy" class="sidebar-deploy-link">{{ $t("auth.login.privacy") }}</RouterLink>
        </div>
      </div>
    </aside>

    <!-- Notification panel overlay -->
    <div v-if="showNotiPanel" class="noti-overlay" @click="closeNotiPanel"></div>
    <div v-if="showNotiPanel" class="noti-panel" :class="{ 'is-maximized': notiMaximized }">
      <div class="noti-panel-header" v-drag-handle="!notiMaximized">
        <span class="noti-panel-title">Inbox</span>
        <button class="noti-refresh" :class="{ spinning: notiRefreshing }" :title="$t('app.refresh')" :disabled="notiRefreshing" @click="refreshNotifications">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('refresh')"></svg>
        </button>
        <button class="noti-refresh" :class="{ 'is-on': inboxAutoOpen }" :title="inboxAutoOpen ? $t('app.inboxAutoOpenDisable') : $t('app.inboxAutoOpenEnable')" @click="toggleInboxAutoOpen">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon(inboxAutoOpen ? 'bell' : 'bell-off')"></svg>
        </button>
        <button class="noti-refresh" :title="notiMaximized ? $t('app.restorePanel') : $t('app.expandPanel')" @click="notiMaximized = !notiMaximized">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon(notiMaximized ? 'minimize' : 'maximize')"></svg>
        </button>
        <button v-if="notiStore.unreadCount > 0" class="noti-read-all" @click="notiStore.markAllAsRead()">
          {{ $t("app.markAllRead") }}
        </button>
        <button class="noti-close" :title="$t('common.close')" @click="closeNotiPanel">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('close')"></svg>
        </button>
      </div>
      <div class="noti-panel-body">
        <div v-if="!notiStore.notifications.length" class="noti-empty">
          {{ $t("app.noNotifications") }}
        </div>
        <div v-for="noti in notiStore.notifications" :key="noti.id" class="noti-item" :class="{ 'noti-unread': !noti.read }" @click="handleNotiClick(noti)">
          <div class="noti-item-icon" :class="`noti-type-${noti.type}`">
            <svg fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" width="16" height="16" v-html="notificationIcon(noti.type)"></svg>
          </div>
          <div class="noti-item-content">
            <p class="noti-item-msg" @click.stop="onNotiMsgClick($event, noti)">
              <span v-if="noti.senderName" class="noti-user-link" @click.stop="
                openUserProfile(noti.senderName);
              closeNotiPanel();
              ">{{ noti.senderName }}</span><span v-if="noti.senderName">&nbsp;</span><span v-html="renderNotiMessage(noti.message, noti.senderName)"></span>
            </p>
            <span class="noti-item-time">{{
              formatNotiTime(noti.createdAt)
              }}</span>
          </div>
          <span v-if="!noti.read" class="noti-dot"></span>
        </div>
      </div>
    </div>

    <main class="main">
      <header class="header">
        <div class="header-left">
          <button class="sidebar-toggle-btn header-sidebar-toggle" :title="sidebarMode === 'open'
              ? $t('app.toggleSidebarOpen')
              : sidebarMode === 'collapsed'
                ? $t('app.toggleSidebarCollapsed')
                : $t('app.toggleSidebarHidden')
            " @click="cycleSidebar">
            <svg v-if="sidebarMode === 'open'" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="22" height="22" v-html="actionIcon('sidebar-collapse')"></svg>
            <svg v-else-if="sidebarMode === 'collapsed'" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="22" height="22" v-html="actionIcon('sidebar-expand')"></svg>
            <svg v-else fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="22" height="22" v-html="actionIcon('menu')"></svg>
          </button>
          <div class="header-titles">
            <h1 class="header-title">{{ pageTitle }}</h1>
            <p class="header-subtitle">{{ pageSubtitle }}</p>
          </div>
        </div>
        <div class="header-right">
          <!-- Pickers travel as one group: on a narrow header they wrap to a second line together
               and leave the icon buttons up on the title line. -->
          <div class="header-pickers">
          <!-- Org picker (IST-112), styled as the team picker. Switching reloads the dashboard via the activeOrgId watcher. -->
          <div v-if="route.name === 'dashboard' && orgStore.memberships.length > 1" class="team-dd" @click.stop>
            <button type="button" class="team-dd-btn" @click="orgDdOpen = !orgDdOpen; teamDdOpen = false">
              <span class="team-dot" :style="{ background: orgDotColor(orgStore.activeMembership) }"></span>
              <span class="team-dd-label">{{ orgStore.activeOrgName }}</span>
              <svg class="team-dd-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-down')"></svg>
            </button>
            <div v-if="orgDdOpen" class="team-dd-list">
              <button v-for="m in orgStore.memberships" :key="m.orgId" type="button" class="team-dd-item" :class="{ selected: m.orgId === orgStore.activeOrgId }" @click="selectOrg(m)">
                <span class="team-dot" :style="{ background: orgDotColor(m) }"></span>
                <span>{{ m.name || m.slug }}</span>
              </button>
            </div>
          </div>
          <div v-if="
            issueStore.isMasterUser &&
            (route.name === 'dashboard' || route.name === 'team')
          " class="team-dd" @click.stop>
            <button type="button" class="team-dd-btn" @click="teamDdOpen = !teamDdOpen; orgDdOpen = false">
              <span v-if="selectedTeam" class="team-dot" :style="{
                background: selectedTeam.color || 'var(--neutral-300)',
              }"></span>
              <span class="team-dd-label">{{
                selectedTeam ? selectedTeam.name : $t("app.allTeams")
                }}</span>
              <svg class="team-dd-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-down')"></svg>
            </button>
            <div v-if="teamDdOpen" class="team-dd-list">
              <button type="button" class="team-dd-item" :class="{ selected: !issueStore.selectedTeamId }" @click="selectTeam('')">
                {{ $t("app.allTeams") }}
              </button>
              <button v-for="t in issueStore.teams" :key="t.id" type="button" class="team-dd-item" :class="{ selected: issueStore.selectedTeamId === t.id }" @click="selectTeam(t.id)">
                <span class="team-dot" :style="{ background: t.color || 'var(--neutral-300)' }"></span>
                <span>{{ t.name }}</span>
              </button>
            </div>
          </div>
          <div class="header-project-slot"></div>
          </div>
          <!-- Narrow headers keep only the project picker; the rest of the tools move behind ⋮. The
               same buttons are reused — the wrapper turns into a popover instead of a row. -->
          <div class="header-tools-wrap" :class="{ open: toolsOpen }" @click.stop>
          <button class="header-theme-toggle header-more-btn" :title="$t('common.more')" @click="toolsOpen = !toolsOpen">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('more-vertical')"></svg>
          </button>
          <div class="header-tools" @click="toolsOpen = false">
          <!-- Two icons rather than one drawing of both: an arrow inside a screen shrinks to
               nothing at this size. -->
          <button v-if="canHandOff && !isStandalone" class="header-theme-toggle header-handoff-btn" :title="$t('app.openInDesktopApp')" @click="handOffToDesktop">
            <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="15" height="15" v-html="actionIcon('arrow-right')"></svg>
            <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="15" height="15" v-html="actionIcon('monitor')"></svg>
          </button>
          <button v-if="isMacDesktopEnv" class="header-theme-toggle" :title="$t('app.showAllTabs')" @click="showAllTabs">
            <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('layout-grid')"></svg>
          </button>
          <button v-if="canRefreshCurrentView" class="header-theme-toggle header-refresh-btn" :class="{ spinning: refreshSpinning }" :title="$t('views.userProfile.refreshAll')" @click="reloadProfileData">
            <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('refresh')"></svg>
          </button>
          <button class="header-theme-toggle" @click="toggleTheme" :title="$t(themeStore.preferenceLabelKey)">
            <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon(themeStore.preferenceIcon)"></svg>
          </button>
          </div>
          </div>
        </div>
      </header>

      <section class="content">
        <RouterView />
      </section>
    </main>
  </div>
  <!-- Held back while the intro is up. An overlay that renders under the curtain — or in the beat
       after sign-in before the curtain has mounted — is one the user never got to watch arrive: it
       flashes, disappears, then returns out of nowhere. Anything that outranks the intro ends it
       instead of hiding behind it (see mustChangePassword below). -->
  <template v-if="!showIntro">
  <IssueRegisterModal v-if="showGlobalCreate" @close="showGlobalCreate = false" @save="showGlobalCreate = false" />
  <!-- App-level issue modal, for overlays that are not a view (e.g. the agent dialogs).
       Opening an issue brings it to the front of the modal stack (IST-8). -->
  <div v-if="issueViewStore.globalIssue">
    <IssueDetailModal
      ref="globalIssueModal"
      :issue="issueViewStore.globalIssue"
      :read-only="issueStore.readOnly"
      @close="issueViewStore.closeGlobalIssue()"
      @switch-issue="(i: any) => (issueViewStore.globalIssue = i)"
      @delete="issueViewStore.closeGlobalIssue()"
    />
  </div>
  <!-- Changed source behind an issue. App-level for the same reason as the issue modal: it opens
       from the agent dialog, which is itself an overlay with nowhere to render one. -->
  <SourceDiffModal v-if="sourceDiffStore.issueCode" />
  <GitGraphModal v-if="gitGraphStore.prefix" />
  <CommandPalette v-if="paletteOpen" @close="closePalette" @open-run="openAgentRun" />
  <AgentToasts v-if="!isAuthPage" />
  <WindowArrangeBar />
  <!-- The agent's entry point is the command palette (Cmd/Ctrl+K, `?` prefix), not a floating
       button: a fixed bottom-left control covered the sidebar's settings button and made it
       unclickable. Reusing the palette also means one input instead of two. -->
  <AgentRunPanel v-if="agentRunId" :run-id="agentRunId" @close="agentRunId = null" />
  <GlobalDialog />
  <!-- IST-87. A site widget's request, waiting for the user to accept it. Desktop app only: nothing
       else delivers one. -->
  <WidgetRequestModal v-if="isTauriEnv && agentSessionStore.widgetRequest" />
  </template>
  <ForcePasswordChangeModal v-if="authStore.currentUser?.mustChangePassword && !isStandalone" />
  <IntroOverlay v-if="showIntro && !isPublicRoute && !isBarePage" :quick="introQuick" :loading="issueStore.loading" :progress="issueStore.loadingProgress" :step="issueStore.loadingStep" :org-name="orgStore.activeOrgName || ''" :user-name="orgStore.activeUserDisplayName || authStore.currentUser?.name || ''" :team-name="issueStore.assignees.find((a) => a.id === authStore.currentUser?.userId)
      ?.teamId
      ? issueStore.getTeamName(
        issueStore.assignees.find(
          (a) => a.id === authStore.currentUser?.userId
        )?.teamId || ''
      )
      : ''
    " @done="showIntro = false" />
</template>

<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  onMounted,
  onUnmounted,
  ref,
  provide,
  watch,
} from "vue";
import { RouterLink, RouterView, useRoute, useRouter } from "vue-router";
import { applyDocumentTitle } from "@/router";
import { useI18n } from "vue-i18n";

import { useIssueStore } from "@/stores/issueStore";
import { useTriggerJobStore } from "@/stores/triggerJobStore";
import IntroOverlay from "@/components/IntroOverlay.vue";
import AgentActivityPanel from "@/components/AgentActivityPanel.vue";
import GlobalDialog from "@/components/GlobalDialog.vue";
import AgentRunPanel from "@/components/AgentRunPanel.vue";
// Loaded on demand — this is a heavy component and most sessions never open it from here.
// Pulled in on demand — it carries the syntax highlighter, which no other screen needs.
const SourceDiffModal = defineAsyncComponent(
  () => import("@/components/SourceDiffModal.vue"),
)
const IssueDetailModal = defineAsyncComponent(
  () => import("@/components/IssueDetailModal.vue"),
);
const GitGraphModal = defineAsyncComponent(
  () => import("@/components/GitGraphModal.vue"),
);
const WidgetRequestModal = defineAsyncComponent(
  () => import("@/components/WidgetRequestModal.vue"),
);
import ForcePasswordChangeModal from "@/components/ForcePasswordChangeModal.vue";
import SidebarSettingsPanel from "@/components/SidebarSettingsPanel.vue";
import {
  usePaletteOpen,
  openPaletteInSearchMode,
  closePalette,
  registerPaletteHotkey,
  unregisterPaletteHotkey,
  paletteHotkeyLabel,
} from "@/composables/useCommandPalette";
import { useAgentNotifyStore } from "@/stores/agentNotifyStore";
import { agentCan, useAgentTargetStore } from "@/stores/agentTargetStore";
import { registerAgentCompletionWatch } from "@/composables/useAgentCompletionWatch";
import { refreshTriggerJobs, startTriggerJobWatch, stopTriggerJobWatch } from "@/composables/useTriggerJobWatch";
import { runAgentBriefing, resetAgentBriefing } from "@/composables/useAgentBriefing";
import { registerTriggerPoke } from "@/composables/useTriggerPoke";
import {
  probeAgentsInBackground,
  checkAgentSetup,
  resetAgentSetupCheck,
} from "@/composables/useAgentSetupCheck";
import AgentToasts from "@/components/AgentToasts.vue";
import WindowArrangeBar from "@/components/WindowArrangeBar.vue";
import { isTauri, invoke, openExternal, toggleTabOverview, isMacDesktop, checkAppUpdate, installAppUpdate, type LinkTarget } from "@/utils/tauri";
import { linkTargetForEvent } from "@/utils/linkOpen";
import { runtimeSetting } from "@/utils/runtimeConfig";
import { canOpenInDesktopApp, openInDesktopApp } from "@/utils/desktopHandoff";
import { isStandalone } from "@/utils/standalone";
import { sanitizeHtml } from "@/utils/jiraMarkup";

const isTauriEnv = isTauri();
// The tab bar and its overview are macOS window features, so the button is hidden elsewhere.
const isMacDesktopEnv = isMacDesktop();
// Only a browser needs the hand-off; inside the desktop app the page is already there.
const canHandOff = canOpenInDesktopApp();
// Nothing tells a page whether `sitk://` has a handler, so a hand-off that left the browser
// standing there is taken as "not installed" and answered with the download page.
const handOffToDesktop = async () => {
  if (!(await openInDesktopApp())) router.push("/downloads");
};
const showAllTabs = () => {
  void toggleTabOverview();
};
import UserAvatar from "@/components/UserAvatar.vue";
import { useAuthStore } from "@/stores/authStore";
import { useOrgStore } from "@/stores/orgStore";
import { useDialog } from "@/stores/dialogStore";
import { useNotificationStore } from "@/stores/notificationStore";
import { usePluginStore } from "@/stores/pluginStore";
import { useDocStore } from "@/stores/docStore";
import { useIssueViewStore } from "@/stores/issueViewStore";
import { useSourceDiffStore } from "@/stores/sourceDiffStore";
import { useGitGraphStore } from "@/stores/gitGraphStore";
import { useAgentSessionStore } from "@/stores/agentSessionStore";
import { useThemeStore } from "@/stores/themeStore";
import { useRelayPairingStore } from "@/stores/relayPairingStore";
import { useAgentBoard } from "@/composables/useAgentBoard";
import { pendingRequests } from "@/api/client";
import { hasToken, readToken, openSeparateSession, separateSessionId } from "@/utils/windowSession";
import { navIcon, notificationIcon, actionIcon, menuIcon } from "@/utils/uiIcons";

const { t } = useI18n();
const dialog = useDialog();
const relayPairing = useRelayPairingStore();
const { attentionCount: agentAttention } = useAgentBoard();
// Who may open the settings stack at all. A non-admin gets in when there is something behind it
// that is theirs rather than the organisation's — the desktop shell's local-agent settings, and,
// since the relay app, the same screen in a browser (D6: only where the server advertises it).
// Without the third term the agent entry inside the panel is unreachable for a non-admin browser
// user, which is most of the people who would connect a relay app.
const canOpenSettings = computed(
  () => authStore.isLoggedIn && (authStore.isAdmin || isTauriEnv || relayPairing.available)
);

const isProjectActive = (proj: { id: string; prefix?: string }) => {
  // Anonymous (public) view: active when it matches the current public project (prefix).
  if (issueStore.readOnly && !issueStore.publicOrgSlug) return (proj.prefix || proj.id) === issueStore.publicPrefix;
  // Docs mode: active when it matches the open document space.
  if (isDocsMode.value) return docsActiveSpace.value === proj.id;
  // Release / timeline / team modes: those views scope by project id in the URL query.
  if (isReleaseMode.value || isGanttMode.value || isTeamMode.value) {
    const q = String(route.query.project || "");
    return !!q && (q === proj.id || q === (proj.prefix || ""));
  }
  if (route.name !== "issues") return false;
  const q = String(route.query.project || "");
  if (!q) return false;
  return q === (proj.prefix || proj.id) || q === proj.id;
};

// Sidebar project links — the public route when anonymous, that project's docs in docs mode, and
// otherwise (the default) the usual slug-ful issue list. Leaving for another menu returns to issue
// mode automatically.
const projectLink = (proj: { id: string; prefix?: string }) => {
  if (issueStore.readOnly && !issueStore.publicOrgSlug)
    return isDocsMode.value
      ? { path: `${issueStore.publicBasePath}/docs/${proj.id}` }
      : { name: "public-project", params: { prefix: proj.prefix || proj.id } };
  if (isDocsMode.value) return { path: withSlug(`/docs/${proj.id}`) };
  if (isReleaseMode.value) return { path: withSlug("/releases"), query: { project: proj.id } };
  if (isGanttMode.value) return { path: withSlug("/gantt"), query: { project: proj.id } };
  if (isTeamMode.value) return { path: withSlug("/team"), query: { project: proj.id } };
  return { path: withSlug("/issues"), query: { project: proj.prefix || proj.id } };
};

const issueStore = useIssueStore();
const triggerJobStore = useTriggerJobStore();
const authStore = useAuthStore();
const notiStore = useNotificationStore();
const pluginStore = usePluginStore();
const showPluginSection = computed(
  () => authStore.isLoggedIn && !issueStore.readOnly && pluginStore.menus.length > 0
);
const docStore = useDocStore();
const orgStore = useOrgStore();
const issueViewStore = useIssueViewStore();
// The app-level issue modal, asked forward by `openIssueByCode` — including when it is already open
// under an agent dialog, which is when asking matters (IST-8).
const globalIssueModal = ref<{ raise: () => void } | null>(null);
watch(
  () => issueViewStore.frontSeq,
  () => {
    if (issueViewStore.frontLayer === "issue") globalIssueModal.value?.raise();
  },
);
const sourceDiffStore = useSourceDiffStore();
const gitGraphStore = useGitGraphStore();
const agentSessionStore = useAgentSessionStore();
// The Git graph opens per project from the sidebar, only in the issue list's project mode.
const canOpenGitGraph = computed(
  () => agentCan("gitGraph") && !isDocsMode.value && !isReleaseMode.value && !issueStore.readOnly
);
// Only projects with a folder on the selected target get the button (IST-43), so the mapping list
// follows the connection and the active org.
const agentTargetStore = useAgentTargetStore();
watch(
  () => [agentTargetStore.status, agentTargetStore.selectedId, orgStore.activeOrgId, agentCan("gitGraph")],
  () => void gitGraphStore.loadMappings(),
  { immediate: true },
);
const route = useRoute();
const router = useRouter();

// New issue: navigate to the create page in page mode, otherwise open the global create modal.
const onGlobalCreate = () => {
  if (issueViewStore.mode === "page") router.push({ name: "issue-create" });
  else showGlobalCreate.value = true;
};

// Prefix a path with the active slug to build a slug-ful URL.
// If there's no slug yet (e.g. just before boot completes), fall back safely to the raw path.
const withSlug = (p: string) => {
  // Anonymous org-public mode (signed out) has no activeSlug, so fall back to publicOrgSlug.
  const slug = orgStore.activeSlug || issueStore.publicOrgSlug;
  return slug ? `/${slug}${p}` : p;
};

// Sidebar role — the per-org role of the active org. With no active membership (single tenant, or
// right after boot) it falls back to the global userRole. Switching orgs switches the role too.
const sidebarRole = computed(() =>
  orgStore.activeMembership?.userRole || authStore.currentUser?.userRole || "user");

// Sidebar org avatar — a custom image/color wins; otherwise an orgId hash color plus the org
// name's first letter.
function orgHashColor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return `hsl(${h % 360} 60% 55%)`;
}
const activeOrgAvatarUrl = computed(() => orgStore.activeMembership?.avatarUrl || "");
const activeOrgAvatarColor = computed(() =>
  orgStore.activeMembership?.avatarColor ||
  (orgStore.activeOrgId ? orgHashColor(orgStore.activeOrgId) : "#999"));
const activeOrgInitial = computed(() => ((orgStore.activeOrgName || "?").charAt(0) || "?").toUpperCase());

// Anonymous (public) view — render the avatar and name from the org info the public bootstrap
// returned.
const publicOrgAvatarUrl = computed(() => issueStore.publicOrg?.avatarUrl || "");
const publicOrgColor = computed(() =>
  issueStore.publicOrg?.avatarColor ||
  (issueStore.publicOrg?.id ? orgHashColor(issueStore.publicOrg.id) : "#999"));
const publicOrgInitial = computed(() => ((issueStore.publicOrg?.name || "?").charAt(0) || "?").toUpperCase());

// Genuine auth pages (login/signup/oauth/reset) render RouterView alone, without the shell.
// Anonymous read-only public views (meta.readOnly) keep the normal shell but shrink the sidebar to
// its anonymous form. meta.bare is for pages that need a session but open in a popup window (the
// site widget's consent screen) — a sidebar in a 460px popup is noise, not navigation.
const isAuthPage = computed(
  () => (route.meta as any).bare === true
    || (route.meta.public === true && route.meta.readOnly !== true && (route.meta as any).shell !== true
      // The policy pages stay inside the shell for a signed-in user: an app window has no back
      // button, so a bare page there is a dead end.
      && !((route.meta as any).shellWhenSignedIn === true && authStore.isLoggedIn))
);
// Pages that must not be covered by the intro (starfield): login/signup/oauth + the anonymous
// public read view.
const isPublicRoute = computed(() => route.meta.public === true);
// Nor the popup pages. The site widget's consent screen is a 460px window the user opened to press
// one button; a full-window starfield in front of it is a curtain with nothing behind it.
const isBarePage = computed(() => (route.meta as any).bare === true);
const isSettingsPage = computed(() => route.meta.admin === true);

// ── Sidebar push/pop ──
type SidebarStack = "main" | "settings";
const SETTINGS_ROUTE_NAMES = new Set([
  "settings",
  "settings-org",
  "settings-triggers",
  "settings-agents",
  "settings-local-agent",
  "settings-email-templates",
  "settings-plugins",
  "settings-accounts",
  "settings-crm",
  "settings-git",
  "settings-widget",
  "users",
]);
const isSettingsRoute = () => SETTINGS_ROUTE_NAMES.has(String(route.name));
const sidebarStack = ref<SidebarStack>(
  isSettingsRoute() ? "settings" : "main"
);
const isSettingsStack = computed(() => sidebarStack.value === "settings");
const openSettingsStack = () => {
  sidebarStack.value = "settings";
  // Skip auto-navigation on mobile (<=768) — a route change makes the route watcher close the
  // sidebar, so instead we keep it open and just show the submenu (SidebarSettingsPanel).
  if (window.innerWidth <= 768) return;
  // Auto-navigate to first available submenu (stay if already there)
  const target = authStore.isAdmin
    ? withSlug("/settings")
    : isTauriEnv
      ? withSlug("/settings/local-agent")
      : null;
  if (target && route.path !== target) router.push(target);
};
const closeSettingsStack = () => {
  sidebarStack.value = "main";
};
watch(
  () => route.name,
  () => {
    sidebarStack.value = isSettingsRoute() ? "settings" : "main";
  }
);

// ── Mobile sidebar toggle ──
type SidebarMode = "open" | "collapsed" | "hidden";
// 'hidden' only allowed on narrow screens (<=768). Otherwise correct 'hidden' to 'collapsed' immediately
// to prevent the sidebar disappearing flash on page load.
const initialSidebarMode = (): SidebarMode => {
  const saved =
    (localStorage.getItem("sidebarMode") as SidebarMode | null) || "open";
  const w = typeof window !== "undefined" ? window.innerWidth : 1280;
  if (w > 768 && saved === "hidden") return "collapsed";
  if (w <= 1000 && w > 768 && saved === "open") return "collapsed";
  return saved;
};
const sidebarMode = ref<SidebarMode>(initialSidebarMode());
const cycleSidebar = () => {
  // Toggle button always switches collapsed ↔ open. Full hidden only via mobile route change / overlay tap.
  sidebarMode.value = sidebarMode.value === "open" ? "collapsed" : "open";
};
const closeSidebar = () => {
  // Fully hide only on narrow screens; otherwise collapse to icons only.
  sidebarMode.value = window.innerWidth <= 768 ? "hidden" : "collapsed";
};
// Name the window after the active organization and whoever is signed in. The browser tab title is
// set per route, but memberships land after the first navigation, so it is re-applied here. Desktop
// needs the same: macOS labels each tab with its window title, and only this side knows which org
// and account are active — the shell sees just a host name. The account matters because two windows
// on the same server can be two different people, and the host name alone cannot tell them apart.
const windowTitle = computed(() => {
  const org = orgStore.activeOrgName;
  const user = authStore.currentUser?.name;
  if (org && user) return `${org} · ${user}`;
  return org || user || "";
});
watch(
  windowTitle,
  (title) => {
    applyDocumentTitle();
    if (!isTauriEnv || !title) return;
    invoke("set_window_title", { title }).catch(() => { /* title is cosmetic */ });
  },
  { immediate: true },
);

watch(sidebarMode, (v) => {
  localStorage.setItem("sidebarMode", v);
});
let prevWidth = typeof window !== "undefined" ? window.innerWidth : 1280;
const onResize = () => {
  const w = window.innerWidth;
  if (w <= 1000 && w > 768 && sidebarMode.value === "open")
    sidebarMode.value = "collapsed";
  // Auto-expand a collapsed sidebar when the window grows past 1000px.
  // (A sidebar collapsed by hand while already wide stays collapsed, since prevWidth is >1000.)
  if (prevWidth <= 1000 && w > 1000 && sidebarMode.value === "collapsed")
    sidebarMode.value = "open";
  if (w > 768 && sidebarMode.value === "hidden")
    sidebarMode.value = "collapsed";
  prevWidth = w;
};
onMounted(() => {
  onResize();
  window.addEventListener("resize", onResize);
});
onUnmounted(() => {
  window.removeEventListener("resize", onResize);
});

const onExternalLinkClick = (e: MouseEvent) => {
  if (e.defaultPrevented) return;
  // Alt-click is the download gesture, which the shell has no answer for; leave it to the webview.
  if (e.button !== 0 || e.altKey) return;
  const anchor = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!anchor) return;
  const href = anchor.getAttribute("href") || "";
  if (!/^(https?:|mailto:)/i.test(href)) return;
  e.preventDefault();
  // An anchor that asks for a new tab (an org sidebar link) gets one inside the app, whatever the
  // profile setting says — the browser answers the same request with target="_blank".
  const own = anchor.dataset.linkTarget as LinkTarget | undefined;
  if (own && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
    void openExternal(href, own);
    return;
  }
  // Shift = new window, Cmd/Ctrl = new tab, plain click = whatever the profile setting says.
  void openExternal(href, linkTargetForEvent(e));
};
onMounted(() => {
  if (!isTauriEnv) return;
  document.addEventListener("click", onExternalLinkClick, true);
});
onUnmounted(() => {
  if (!isTauriEnv) return;
  document.removeEventListener("click", onExternalLinkClick, true);
});

// Close sidebar on route change
watch(
  () => route.path,
  () => {
    if (window.innerWidth <= 768) closeSidebar();
  }
);
// Refresh sidebar counts once an issue mutation is saved (not at the optimistic stage)
watch(
  () => issueStore.issueSavedCount,
  () => {
    issueStore.loadSidebarStats({ force: true }).catch(() => { });
  }
);

// Browser-only account menu (IST-73): 로그아웃 and 다른 계정으로 열기.
const accountMenuOpen = ref(false);
const accountMenuRef = ref<HTMLElement | null>(null);
const isSeparateSession = !!separateSessionId();
const openOtherAccount = () => {
  accountMenuOpen.value = false;
  openSeparateSession();
};
const closeAccountMenuOutside = (e: MouseEvent) => {
  if (accountMenuOpen.value && !accountMenuRef.value?.contains(e.target as Node)) accountMenuOpen.value = false;
};
onMounted(() => document.addEventListener("mousedown", closeAccountMenuOutside));
onUnmounted(() => document.removeEventListener("mousedown", closeAccountMenuOutside));

const logout = async () => {
  await authStore.logout();
  issueStore.resetAll();
  showIntro.value = false;
  // The desktop shell has already sent this window back to the server picker.
  if (!isTauriEnv) router.push("/login");
};

// ── Notification panel ──
const showNotiPanel = ref(false);
// Inbox fullscreen toggle — when on, dragging and resizing are disabled and it fills the screen.
const notiMaximized = ref(false);
// The popup's horizontal position comes from a CSS variable keyed to the sidebar width per mode, so
// it sits flush against the sidebar whether collapsed or expanded.
// (Previously an inline style from getBoundingClientRect at click time didn't take effect in
//  collapsed mode, so it fell back to the CSS default --sidebar-w (260px) and left a large gap
//  beside the 64px sidebar.)
// The 64px collapsed width matches the .sidebar-collapsed rule in main.scss. On mobile the
// stylesheet handles full width.
const notiPanelLeft = computed(() =>
  sidebarMode.value === "collapsed" ? "calc(64px + 8px)" : "calc(var(--sidebar-w) + 8px)",
);
const toggleNotiPanel = () => {
  showNotiPanel.value = !showNotiPanel.value;
};
const closeNotiPanel = () => {
  showNotiPanel.value = false;
};
// Whether the Inbox pops open by itself when unread notifications land after sign-in.
// Shared with the same switch in the profile settings via this localStorage key.
const INBOX_AUTO_OPEN_KEY = "it-inbox-auto-open";
const inboxAutoOpen = ref(localStorage.getItem(INBOX_AUTO_OPEN_KEY) !== "false");
const toggleInboxAutoOpen = () => {
  inboxAutoOpen.value = !inboxAutoOpen.value;
  localStorage.setItem(INBOX_AUTO_OPEN_KEY, String(inboxAutoOpen.value));
};
const notiRefreshing = ref(false);
const refreshNotifications = async () => {
  if (notiRefreshing.value) return;
  notiRefreshing.value = true;
  try {
    await notiStore.loadNotifications();
  } catch (e) {
    console.error(e);
  }
  setTimeout(() => {
    notiRefreshing.value = false;
  }, 400);
};

// Jump from a notification to an issue — follows the view mode ('page'/'modal').
// page: go straight to the issue detail page (remembering the current screen as the return
// target); modal: the usual ?code= on the list.
const gotoIssueByCode = (code: string) => {
  if (issueViewStore.mode === "page") {
    const query = { ...route.query };
    delete query.code;
    delete query.modal;
    issueViewStore.rememberListReturn({ path: route.path, query });
    router.push({ name: "issue-detail", params: { code } });
    return;
  }
  router.push({ path: "/issues", query: { code } });
};

const onNotiMsgClick = (e: MouseEvent, noti: any) => {
  const target = e.target as HTMLElement;
  if (target.classList.contains("noti-code-link")) {
    e.preventDefault();
    const code = target.getAttribute("data-code");
    if (code) {
      gotoIssueByCode(code);
      closeNotiPanel();
    }
    if (!noti.read) notiStore.markAsRead(noti.id);
    return;
  }
  handleNotiClick(noti);
};

const handleNotiClick = async (noti: any) => {
  if (!noti.read) await notiStore.markAsRead(noti.id);
  // Document notification — go straight to the doc-code share link (DocsView resolves the code)
  if (noti.docCode) {
    closeNotiPanel();
    router.push(withSlug(`/docs/${noti.docCode}`));
    return;
  }
  if (noti.issueCode) {
    closeNotiPanel();
    gotoIssueByCode(noti.issueCode);
    return;
  }
  if (noti.issueId && noti.projectId) {
    router.push({
      path: "/issues",
      query: { project: noti.projectId, issue: noti.issueId },
    });
  }
  closeNotiPanel();
};

const formatNotiTime = (ts: string) => {
  if (!ts) return "";
  const diff = Date.now() - new Date(ts).getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return t("time.justNow");
  if (min < 60) return t("time.minutesAgo", { n: min });
  const hr = Math.floor(min / 60);
  if (hr < 24) return t("time.hoursAgo", { n: hr });
  const day = Math.floor(hr / 24);
  return t("time.daysAgo", { n: day });
};

const notiMessageWithoutSender = (message: string, senderName: string) => {
  let msg = message;
  if (senderName) {
    const escaped = senderName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    msg = msg.replace(new RegExp(`^${escaped}(님이)?\\s*`), "");
  }
  return msg;
};

const renderNotiMessage = (message: string, senderName: string) => {
  let msg = notiMessageWithoutSender(message, senderName);
  // Convert [JOO-1] style codes to links
  msg = msg.replace(/\[([A-Z0-9]+-\d+)\]/g, (_, code) => {
    return `<a class="noti-code-link" data-code="${code}" href="/issues?code=${encodeURIComponent(
      code
    )}">${code}</a>`;
  });
  // The notification templates carry intentional <strong> markup, but the values interpolated into
  // them — issue titles above all — are attacker-controlled. Sanitizing keeps the template's markup
  // and drops anything injected through a title (SEC-06).
  return sanitizeHtml(msg);
};

// ── Navigate to user profile page ──
const openUserProfile = (userName: string) => {
  if (!authStore.isLoggedIn) return; // anonymous (public) view: no navigating to user profiles
  const assignee = issueStore.assignees.find((a) => a.name === userName);
  // Push a path — named routes require orgSlug and fail to navigate without it. The router fixes
  // up the slug for /profile/:id.
  if (assignee) router.push(`/profile/${assignee.id}`);
};

const myColor = computed(() =>
  issueStore.getAssigneeColor(authStore.currentUser?.userId || "")
);
const myColorDark = computed(() => {
  const hex = myColor.value.replace("#", "");
  const r = Math.max(0, parseInt(hex.substring(0, 2), 16) - 40);
  const g = Math.max(0, parseInt(hex.substring(2, 4), 16) - 40);
  const b = Math.max(0, parseInt(hex.substring(4, 6), 16) - 40);
  return `#${r.toString(16).padStart(2, "0")}${g
    .toString(16)
    .padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
});

const goToMyProfile = () => {
  if (!authStore.currentUser) return;
  const me = issueStore.assignees.find(
    (a) => a.id === authStore.currentUser!.userId
  );
  // Push a path — named routes require orgSlug and fail to navigate without it. The router fixes
  // up the slug for /profile/:id.
  if (me) router.push(`/profile/${me.id}`);
};

// Global provides (used by child components)
provide("sidebarMode", sidebarMode);
provide("openUserProfile", openUserProfile);

// ── Dark theme (delegated to themeStore) ──
// Show the intro (starfield) until boot finishes, including on a first visit or refresh while
// already signed in (a token is present). It covers the window where the shell has rendered but the
// content is still empty. If token validation fails (expired, …) the else branch in onMounted turns
// showIntro off.
const showIntro = ref(hasToken());

// Toast cards render under the intro overlay, so anything pushed while it is up arrives where
// nobody can see it and then appears out of nowhere once the overlay leaves. Held until the
// overlay is gone — a notice the user did not watch arrive reads as something that broke.
function afterIntro(run: () => void) {
  if (!showIntro.value) {
    run();
    return;
  }
  const stop = watch(showIntro, (visible) => {
    if (visible) return;
    stop();
    run();
  });
}
// A forced password change is the reason the user cannot get in, so it takes the curtain down
// rather than waiting behind it. Every other overlay waits for the intro to finish.
watch(
  () => authStore.currentUser?.mustChangePassword,
  (must) => {
    if (must) showIntro.value = false;
  }
);

// Booting with a token (a refresh) ends quickly; an explicit login plays the full animation
// (quick=false). At login time there's no token so it starts false, and the watcher keeps it false
// after a successful login too.
const introQuick = ref(hasToken());
const appReady = ref(false);
provide("showIntro", showIntro);
const themeStore = useThemeStore();
const toggleTheme = () => themeStore.cycleMode();

// Header tool overflow (⋮) — only rendered as a menu on a narrow header; see .header-tools-wrap.
const toolsOpen = ref(false);
const closeTools = () => { toolsOpen.value = false; };
onMounted(() => document.addEventListener("click", closeTools));
onUnmounted(() => document.removeEventListener("click", closeTools));
// Force-refresh current view data — re-fetch API only, no page reload.
// Each view listens for the 'view:refresh' window event and calls its own refresh function.
// (Both events dispatched for backward compat with legacy 'profile:refresh'.)
const REFRESHABLE_ROUTES = new Set(["profile", "issues", "releases", "gantt", "team", "dashboard", "crm-dashboard", "accounts"]);
const canRefreshCurrentView = computed(() => REFRESHABLE_ROUTES.has(String(route.name)));
// Short spin animation on click — visual feedback regardless of actual fetch completion.
const refreshSpinning = ref(false);
const reloadProfileData = () => {
  if (refreshSpinning.value) return;
  refreshSpinning.value = true;
  window.dispatchEvent(new CustomEvent("view:refresh"));
  window.dispatchEvent(new CustomEvent("profile:refresh"));
  setTimeout(() => { refreshSpinning.value = false; }, 700);
};

let pollTimer: ReturnType<typeof setInterval> | null = null;
let metaTimer: ReturnType<typeof setInterval> | null = null;

// Landing directly on an issue or release (notification link, share link, …) opts out of
// auto-opening the Inbox.
const isDirectIssueOrReleaseAccess = () =>
  route.name === "issue-detail" ||
  !!route.query.code ||
  !!route.query.release ||
  !!route.query.releasePrefix;

const maybeAutoOpenInbox = () => {
  if (!inboxAutoOpen.value) return;
  if (isDirectIssueOrReleaseAccess()) return;
  if (notiStore.unreadCount > 0) showNotiPanel.value = true;
};

// Desktop only. Asked once per sign-in: the manifest lives on the server the app is connected to,
// so a customer that never published a build simply has none and nothing is shown.
const promptForAppUpdate = async () => {
  const info = await checkAppUpdate();
  if (!info?.available || !info.version) return;
  const ok = await dialog.confirm({
    title: t("app.update.title"),
    message: t("app.update.message", { current: info.currentVersion, next: info.version }),
    confirmLabel: t("app.update.install"),
  });
  if (!ok) return;
  try {
    // Installing restarts the app, so nothing after this runs on success.
    await installAppUpdate();
  } catch (e: any) {
    await dialog.alert({ title: t("app.update.failedTitle"), message: e?.message || t("app.update.failed") });
  }
};

const bootAfterLogin = () => {
  if (isTauriEnv) void promptForAppUpdate();
  // Whether this deployment offers the relay decides if a non-admin sees the settings entry at all
  // (`canOpenSettings`). Asked after login rather than on mount because the endpoint is
  // authenticated, and skipped in the desktop shell, which is already allowed in. One-shot and
  // silent inside the store.
  if (!isTauriEnv) void relayPairing.loadManifest();
  issueStore.loadMeta().then(() => {
    // Regular users are already scoped to their own projects via backend projectIdScope,
    // so selectedTeamId is not set automatically.
    issueStore.loadDashboardStats().catch(() => { });
    issueStore.loadSidebarStats().catch(() => { });
  });
  notiStore.loadNotifications().then(maybeAutoOpenInbox);
  void pluginStore.loadMenus();
  // Poll notifications every 10 minutes
  if (!pollTimer)
    pollTimer = setInterval(() => {
      notiStore.loadNotifications();
    }, 600000);
  // Refresh team/project/user metadata every 5 minutes
  if (!metaTimer)
    metaTimer = setInterval(() => {
      issueStore.refreshMeta();
    }, 300000);
  // Personal triggers park work in a queue only a desktop can take. Its own timer, because the
  // ten-minute notification poll is far too slow for something a person is waiting on, and
  // because the runner has to recover any job already in flight before it does anything else.
  if (isTauriEnv) void triggerJobStore.startRunner();
  // Separate from the runner: the job may run on another computer, and its state changes are
  // announced here whichever machine took it (IST-28).
  startTriggerJobWatch({ paused: () => isAuthPage.value });
};

onMounted(async () => {
  // What the selected execution target can do decides whether the agent entry points appear at
  // all (RLY-2-9). The desktop shell answers from a constant; a relay target has to be asked, so
  // it is asked once here rather than by whichever screen happens to open first.
  void useAgentTargetStore().refresh();

  // Before login: what is installed on this machine does not depend on who signs in, and having
  // the candidates ready is what lets the check below distinguish "nothing installed" from
  // "installed but not registered".
  probeAgentsInBackground();

  const isPublicPage = route.meta.public === true && (route.meta as any).shellWhenSignedIn !== true;

  // router beforeEach may have already called load() → prevent duplicate call
  if (!authStore.isLoggedIn) await authStore.load();
  if (authStore.isLoggedIn && !isPublicPage) {
    bootAfterLogin();
    // After boot, not before: it reads the org-scoped dashboard aggregate, which needs the active
    // organization resolved. The setup check needs the same thing — it is per organization.
    afterIntro(() => {
      void runAgentBriefing();
      void checkAgentSetup();
    });
  } else {
    // Close loading screen if login fails (e.g. expired token)
    showIntro.value = false;
  }
  appReady.value = true;
});

// Ensure sidebar counts and notification polling activate on login even from public pages like /login
watch(
  () => authStore.isLoggedIn,
  (loggedIn, prev) => {
    if (loggedIn && !prev) {
      introQuick.value = false;
      bootAfterLogin();
      afterIntro(() => {
        void runAgentBriefing();
        void checkAgentSetup();
      });
    }
    // Signing out clears the once-per-launch guard, so the next person to sign in is briefed on
    // their own work rather than inheriting the previous session's silence.
    // Signing out stops the runner: a claim made with the next person's session would be theirs.
    if (!loggedIn && prev) { resetAgentBriefing(); resetAgentSetupCheck(); triggerJobStore.stopRunner(); stopTriggerJobWatch(); }
  }
);

// Back in the shell from an auth page: announce what changed there now, not at the next poll.
watch(isAuthPage, (auth, prev) => {
  if (!prev || auth) return;
  refreshTriggerJobs();
  // Signing in does not reload the page, and an app window's agent connection needs the login that
  // has just arrived (IST-86-4).
  const target = useAgentTargetStore();
  if (target.isAppWindow) void target.refresh();
});

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer);
  if (metaTimer) clearInterval(metaTimer);
  triggerJobStore.stopRunner();
  stopTriggerJobWatch();
});

// Reload notifications on page navigation
watch(
  () => route.path,
  () => {
    if (authStore.isLoggedIn) notiStore.loadNotifications();
  }
);

// On an active-org switch, reload meta (projects/teams/users/releases) and the aggregates.
// The backend returns only the projects visible to the active org (via the X-Org-Id header), so the
// project list changes.
watch(
  () => orgStore.activeOrgId,
  (next, prev) => {
    if (!authStore.isLoggedIn || !next || next === prev || prev == null) return;
    pluginStore.reset();
    void pluginStore.loadMenus();
    issueStore.loadMeta().then(() => {
      issueStore.loadDashboardStats().catch(() => {});
      issueStore.loadSidebarStats().catch(() => {});
    });
  }
);

const routeMeta = computed(
  () =>
    route.meta as {
      title?: string;
      subtitle?: string;
      titleKey?: string;
      subtitleKey?: string;
    }
);
const pageTitle = computed(() =>
  routeMeta.value.titleKey
    ? t(routeMeta.value.titleKey)
    : routeMeta.value.title ?? t("app.title")
);
const pageSubtitle = computed(() =>
  routeMeta.value.subtitleKey
    ? t(routeMeta.value.subtitleKey)
    : routeMeta.value.subtitle ?? t("app.subtitle")
);

// Per-project open count in sidebar — uses projects[] from /stats/sidebar (only projects accessible to the user).
// In docs mode, show each project's document count instead of its issue count.
const projectStats = computed(() => {
  if (isReleaseMode.value) {
    const map = new Map<string, number>();
    for (const r of issueStore.releases) {
      if (r.status !== "planned") continue;
      map.set(r.projectId, (map.get(r.projectId) ?? 0) + 1);
    }
    return issueStore.userProjects.map((proj) => ({
      ...proj,
      count: map.get(proj.id) ?? 0,
    }));
  }
  if (isDocsMode.value) {
    return issueStore.userProjects.map((proj) => ({
      ...proj,
      count: docStore.spaceCounts[proj.id] ?? 0,
    }));
  }
  const map = new Map(
    (issueStore.sidebarStats?.projects ?? []).map((p) => [p.projectId, p.open])
  );
  return issueStore.userProjects.map((proj) => ({
    ...proj,
    count: map.get(proj.id) ?? 0,
  }));
});

// Sidebar due/todo/in-progress counts — from /stats/sidebar my (all issues assigned to the current user, including sub-issues)
const myTodoCount = computed(() => issueStore.sidebarStats?.my.todo ?? 0);
const myInProgressCount = computed(
  () => issueStore.sidebarStats?.my.doing ?? 0
);
const myDueSoonCount = computed(() => issueStore.sidebarStats?.my.dueSoon ?? 0);
const myOverdueCount = computed(() => issueStore.sidebarStats?.my.overdue ?? 0);

const apiDocsUrl = computed(() => {
  const base = (import.meta.env.VITE_API_URL || "http://localhost:4000/api").replace(/\/$/, "");
  const token = readToken() || "";
  return token
    ? `${base}/docs?token=${encodeURIComponent(token)}`
    : `${base}/docs`;
});
const appVersion = __APP_VERSION__;
const copyrightYear = new Date().getFullYear();
const deployLogUrl = runtimeSetting("deployLogUrl", import.meta.env.VITE_DEPLOY_LOG_URL as string | undefined);
const hasNewDeploy = ref(false);
try {
  hasNewDeploy.value =
    localStorage.getItem("deploy-history-seen-version") !== appVersion;
} catch {
  /* ignore */
}
const onDeployLinkClick = () => {
  try {
    localStorage.setItem("deploy-history-seen-version", appVersion);
  } catch {
    /* ignore */
  }
  hasNewDeploy.value = false;
};
const sidebarSearch = ref("");
const sidebarSearchInput = ref<HTMLInputElement | null>(null);
const onSidebarSearchFocus = () => {
  if (sidebarMode.value !== "open") sidebarMode.value = "open";
};
const onSidebarSearchClick = () => {
  if (sidebarMode.value !== "open") {
    sidebarMode.value = "open";
    setTimeout(() => sidebarSearchInput.value?.focus(), 50);
  }
};
// Anonymous (public) view only — searches within the current public project.
// (For signed-in users the command palette handles issue and document search.)
const submitSidebarSearch = () => {
  const q = sidebarSearch.value.trim();
  if (!q) return;
  router.push({ name: "public-project", params: { prefix: issueStore.publicPrefix }, query: { q } });
  sidebarSearch.value = "";
};

// Docs mode — while on a docs route, the sidebar project list acts as per-project document spaces.
const isDocsMode = computed(() => route.name === "docs" || route.name === "public-docs");
// Release / timeline / team modes — while on those routes the sidebar project list filters that
// view instead of jumping back to the issue list.
const isReleaseMode = computed(() => route.name === "releases" || route.name === "public-releases");
const isGanttMode = computed(() => route.name === "gantt" || route.name === "public-gantt");
const isTeamMode = computed(() => route.name === "team" || route.name === "public-team");
const docsActiveSpace = computed(() => {
  if (!isDocsMode.value) return "";
  // Bare /docs is the all-spaces list, so no sidebar space is highlighted then.
  const sid = typeof route.params.spaceId === "string" && route.params.spaceId ? route.params.spaceId : "all";
  return sid;
});
const orgSpaceCount = computed(() => docStore.spaceCounts["org"] ?? 0);
// Load per-project document counts when entering docs mode (for the sidebar counts).
watch(isDocsMode, (on) => {
  if (on && authStore.isLoggedIn) docStore.loadSpaceCounts({ silent: true }).catch(() => {});
}, { immediate: true });
const teamDdOpen = ref(false);
const selectedTeam = computed(
  () => issueStore.teams.find((t) => t.id === issueStore.selectedTeamId) || null
);

// ── Global command palette (Cmd/Ctrl+K) ──
const paletteOpen = usePaletteOpen();
const agentNotify = useAgentNotifyStore();

// Opening the palette is the user attending to it, whether or not they came because of the
// blink. Leaving it lit afterwards would train them to ignore it.
watch(paletteOpen, (open) => { if (open) agentNotify.clearPaletteAlert(); });

// Tabbing onto the search trigger should open the palette, not just clicking it. The palette hands
// focus back to whatever opened it when it closes, though, which would land right here and reopen
// it — so ignore the beat straight after a close, or Escape could never get out.
let reopenBlockedUntil = 0;
watch(paletteOpen, (open) => { if (!open) reopenBlockedUntil = Date.now() + 250; });
const onPaletteTriggerFocus = () => {
  if (Date.now() < reopenBlockedUntil) return;
  openPaletteInSearchMode();
};
registerAgentCompletionWatch();
// IST-28: an issue change may have queued a personal-trigger job; the relay app here is told to look.
registerTriggerPoke();
// AIW-3-3: which run the agent panel is showing, if any.
const agentRunId = ref<string | null>(null);
function openAgentRun(runId: string) { agentRunId.value = runId; }
const paletteHint = paletteHotkeyLabel();
const CommandPalette = defineAsyncComponent(
  () => import("@/components/CommandPalette.vue")
);

// ── Global new issue creation ──
const IssueRegisterModal = defineAsyncComponent(
  () => import("@/components/IssueRegisterModal.vue")
);
const showGlobalCreate = ref(false);
const selectTeam = (id: string) => {
  issueStore.selectedTeamId = id;
  teamDdOpen.value = false;
};
const closeTeamDropdown = () => {
  teamDdOpen.value = false;
  orgDdOpen.value = false;
};
// Dashboard org picker (IST-112): same navigation as OrgSwitcher — the current path under the new slug.
const orgDdOpen = ref(false);
const orgDotColor = (m: { orgId: string; avatarColor?: string | null } | null) =>
  m ? m.avatarColor || orgHashColor(m.orgId) : "var(--neutral-300)";
const selectOrg = (m: { orgId: string; slug: string }) => {
  orgDdOpen.value = false;
  if (m.orgId === orgStore.activeOrgId) return;
  orgStore.setActiveOrgId(m.orgId);
  router.push(`/${m.slug}${route.fullPath.replace(/^\/[^/]+/, "")}`);
};
onMounted(() => {
  document.addEventListener("click", closeTeamDropdown);
  registerPaletteHotkey();
});
onUnmounted(() => {
  document.removeEventListener("click", closeTeamDropdown);
  unregisterPaletteHotkey();
});

// A sidebar entry: either a built-in menu (labelKey + route name) or an org custom link
// (label + url). href is set only for external addresses; an in-app path uses `to`.
interface NavItem {
  key: string;
  to?: string;
  href?: string;
  labelKey?: string;
  label?: string;
  name?: string;
  icon?: string;
  newTab?: boolean;
  // A folder holds its submenu here; `sub` marks an entry rendered inside one.
  children?: NavItem[];
  sub?: boolean;
}
const navLabel = (item: NavItem): string => item.label || (item.labelKey ? t(item.labelKey) : item.key);
const navItemIcon = (item: NavItem): string => (item.icon ? menuIcon(item.icon) : navIcon(item.key));

// Org-defined sidebar links (org settings → sidebar menu).
const customNavItems = computed<NavItem[]>(() =>
  (orgStore.activeMembership?.navMenu?.links || []).map((l) => ({
    key: l.id,
    label: l.label,
    icon: l.icon || "link",
    newTab: l.newTab !== false,
    ...(/^https?:\/\//i.test(l.url) ? { href: l.url } : { to: l.url }),
  }))
);

// Apply the org's saved order. Entries missing from it — a menu added by a later release, or one
// only visible to some users — keep their default order and follow the ordered ones.
function applyNavOrder(items: NavItem[]): NavItem[] {
  const order = orgStore.activeMembership?.navMenu?.order || [];
  if (!order.length) return items;
  return items
    .map((it, i) => ({ it, i, rank: order.indexOf(it.key) }))
    .sort((a, b) => {
      if (a.rank === b.rank) return a.i - b.i;
      if (a.rank < 0) return 1;
      if (b.rank < 0) return -1;
      return a.rank - b.rank;
    })
    .map((x) => x.it);
}

// Pull the org's folders out of the flat list. A folder that ended up empty — its menus are all
// hidden for this user — is dropped rather than rendered as a dead entry.
function groupIntoFolders(items: NavItem[]): NavItem[] {
  const folders = orgStore.activeMembership?.navMenu?.folders || [];
  if (!folders.length) return items;
  const taken = new Set<string>();
  const grouped: NavItem[] = [];
  for (const f of folders) {
    const children = (f.children || []).flatMap((k) => {
      const found = items.find((it) => it.key === k);
      if (!found) return [];
      taken.add(k);
      return [{ ...found, sub: true }];
    });
    if (children.length) grouped.push({ key: f.id, label: f.label, icon: f.icon || "folder", children });
  }
  return [...items.filter((it) => !taken.has(it.key)), ...grouped];
}

const navItems = computed<NavItem[]>(() => {
  // Anonymous single-project public view (/public/:prefix): point at the public routes scoped to
  // that project. Org-wide public access (publicOrgSlug) uses the regular withSlug items below.
  if (issueStore.readOnly && !issueStore.publicOrgSlug) {
    const p = issueStore.publicBasePath;
    return [
      { to: `${p}/dashboard`, labelKey: "nav.dashboard", key: "dashboard", name: "public-dashboard" },
      { to: p, labelKey: "nav.issues", key: "issues", name: "public-project" },
      { to: `${p}/gantt`, labelKey: "nav.timeline", key: "timeline", name: "public-gantt" },
      { to: `${p}/releases`, labelKey: "nav.release", key: "release", name: "public-releases" },
      { to: `${p}/team`, labelKey: "nav.team", key: "team", name: "public-team" },
      { to: `${p}/docs`, labelKey: "nav.docs", key: "docs", name: "public-docs" },
    ];
  }
  if (!authStore.isLoggedIn && !issueStore.readOnly) {
    return isTauriEnv
      ? [{ to: "/agents", labelKey: "nav.agents", key: "agents", name: "agents-local" }]
      : [];
  }
  const items = [
    { to: withSlug("") || "/", labelKey: "nav.dashboard", key: "dashboard", name: "dashboard" },
    { to: withSlug("/issues"), labelKey: "nav.issues", key: "issues", name: "issues" },
    { to: withSlug("/gantt"), labelKey: "nav.timeline", key: "timeline", name: "gantt" },
    { to: withSlug("/releases"), labelKey: "nav.release", key: "release", name: "releases" },
    { to: withSlug("/team"), labelKey: "nav.team", key: "team", name: "team" },
    { to: withSlug("/docs"), labelKey: "nav.docs", key: "docs", name: "docs" },
  ];
  // 에이전트 관리 (RLY-5-27). This was `isTauriEnv` alone, from when the desktop shell was the only
  // way to run an agent; the relay gave a browser the same screen, and the entry stayed hidden — so
  // the page existed, the sidebar label existed, and nothing led to it. D6: only where the server
  // advertises the relay, because otherwise a browser has nothing to manage.
  //
  // Sessions come from this machine rather than the API, so the page itself works signed out —
  // but '/:orgSlug/agents' does not, since it sits behind the auth guard. An anonymous viewer
  // (read-only public mode included) gets the slug-less public route instead.
  if (isTauriEnv || relayPairing.available) {
    const signedIn = authStore.isLoggedIn;
    items.push({
      to: signedIn ? withSlug("/agents") : "/agents",
      labelKey: "nav.agents",
      key: "agents",
      name: signedIn ? "agents" : "agents-local",
    });
  }
  // The CRM dashboard only appears with at least one CRM-template project. (Company management and
  // categories moved under settings.)
  if (issueStore.projects.some((p) => p.template === "crm")) {
    items.push({ to: withSlug("/crm-dashboard"), labelKey: "nav.crmDashboard", key: "crm-dashboard", name: "crm-dashboard" });
  }
  return applyNavOrder(groupIntoFolders([...items, ...customNavItems.value]));
});

// Which folders are open. A folder holding the current page opens on its own, so navigating into
// one and reloading does not hide where you are.
const openFolders = ref<Set<string>>(new Set());
const isFolderOpen = (item: NavItem): boolean =>
  openFolders.value.has(item.key) ||
  (item.children || []).some((c) => (c.name ? route.name === c.name : c.to && route.path === c.to));
const toggleFolder = (key: string) => {
  const next = new Set(openFolders.value);
  next.has(key) ? next.delete(key) : next.add(key);
  openFolders.value = next;
};

// Folders are flattened here rather than nested in the template, so one row markup serves both
// levels.
const navRendered = computed<NavItem[]>(() =>
  navItems.value.flatMap((it) =>
    it.children ? [it, ...(isFolderOpen(it) ? it.children : [])] : [it]
  )
);
</script>

<style scoped lang="scss">
/* Marks a sidebar entry that leaves the page — the browser opens a new tab or window (its own
   setting decides), the desktop app a tab of its own. */
.nav-external-icon {
  width: 12px;
  height: 12px;
  margin-left: auto;
  flex-shrink: 0;
  opacity: 0.55;
}

/* Count of agent sessions waiting on this user. Pinned to the icon's corner when collapsed. */
.nav-attention {
  margin-left: auto;
  flex-shrink: 0;
  min-width: 18px;
  padding: 0 5px;
  border-radius: var(--radius-full);
  background: var(--danger-base);
  color: var(--neutral-0);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 18px;
  text-align: center;
}
.sidebar-collapsed .nav-attention {
  position: absolute;
  top: 2px;
  right: 2px;
  min-width: 14px;
  padding: 0 3px;
  line-height: 14px;
  font-size: 10px;
}
.sidebar-collapsed .sidebar-nav-item { position: relative; }

/* An org folder and the submenu it opens. */
.nav-folder-btn {
  width: 100%;
  background: none;
  border: none;
  font: inherit;
  color: inherit;
  cursor: pointer;
  text-align: left;

  &.open .nav-folder-chev { transform: rotate(0deg); }
}

.nav-folder-chev {
  width: 12px;
  height: 12px;
  margin-left: auto;
  flex-shrink: 0;
  opacity: 0.55;
  transform: rotate(-90deg);
  transition: transform 0.15s;
}

.nav-sub-item { padding-left: 32px; }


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
}

.team-dd-btn:hover {
  border-color: var(--neutral-300);
}

.team-dd-label {
  flex: 1;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.team-dd-chev {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  opacity: 0.5;
}

.team-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex-shrink: 0;
}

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
}

.team-dd-item:hover {
  background: var(--neutral-50);
}

.team-dd-item.selected {
  background: var(--primary-50);
  color: var(--primary-700);
  font-weight: 600;
}

.sidebar-user-org-line {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.sidebar-user-org-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  color: #fff;
  font-size: 8px;
  font-weight: 700;
  flex-shrink: 0;
  overflow: hidden;

  img { width: 100%; height: 100%; object-fit: cover; }
}
.sidebar-user-org-name {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Anonymous (public) view — org avatar */
.sidebar-public-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: var(--radius-xl);
  color: #fff;
  font-weight: 700;
  font-size: var(--text-md);
  flex-shrink: 0;
  overflow: hidden;
}
.sidebar-public-avatar.collapsed {
  width: 32px;
  height: 32px;
}
.sidebar-public-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
</style>
