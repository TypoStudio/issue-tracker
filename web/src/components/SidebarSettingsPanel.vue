<template>
  <div
    class="settings-panel"
    :class="{ 'is-active': active, 'transitions-ready': ready }"
  >
    <div
      class="flex items-center gap-2 py-2 border-b border-x-0 border-t-0 border-solid border-[var(--sidebar-border)] bg-transparent"
      :class="isCollapsed ? 'px-2 justify-center' : 'px-2'"
    >
      <button
        type="button"
        class="settings-back-btn"
        :title="$t('app.settingsBack')"
        :aria-label="$t('app.settingsBack')"
        @click="$emit('back')"
      >
        <svg
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          viewBox="0 0 24 24"
          width="18"
          height="18"
          v-html="actionIcon('arrow-left')"
        ></svg>
      </button>
      <span
        v-if="!isCollapsed"
        class="text-sm font-semibold text-[var(--sidebar-text-primary)]"
        >{{ $t("app.settingsMenuTitle") }}</span
      >
    </div>

    <nav class="flex flex-col gap-0.5 py-2 overflow-y-auto outline-none" ref="navEl" tabindex="-1">
      <!-- 1) Project settings -->
      <RouterLink
        v-if="authStore.isAdmin"
        :to="withSlug('/settings')"
        class="sidebar-nav-item"
        :class="{ active: $route.name === 'settings' }"
      >
        <svg
          class="nav-icon"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          viewBox="0 0 24 24"
          v-html="navIcon('settings')"
        ></svg>
        <span>{{ $t("app.projectSettings") }}</span>
      </RouterLink>

      <!-- 2) CRM taxonomy -->
      <RouterLink
        v-if="hasCrmProject && authStore.isAdmin"
        :to="withSlug('/settings/crm')"
        class="sidebar-nav-item"
        :class="{ active: $route.name === 'settings-crm' }"
      >
        <svg
          class="nav-icon"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          viewBox="0 0 24 24"
          v-html="actionIcon('list-filter')"
        ></svg>
        <span>{{ $t("app.crmTaxonomy") }}</span>
      </RouterLink>

      <div class="settings-divider" role="separator"></div>

      <!-- 3) Org management -->
      <RouterLink
        v-if="canManageOrg"
        :to="withSlug('/settings/org')"
        class="sidebar-nav-item"
        :class="{ active: $route.name === 'settings-org' }"
      >
        <svg
          class="nav-icon"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          viewBox="0 0 24 24"
          v-html="actionIcon('buildings')"
        ></svg>
        <span>{{ $t("app.orgManagement") }}</span>
        <span class="nav-admin-tag">{{ $t("app.orgAdminTag") }}</span>
      </RouterLink>

      <!-- 4) User management -->
      <RouterLink
        v-if="authStore.isAdmin"
        :to="withSlug('/users')"
        class="sidebar-nav-item"
        :class="{ active: $route.name === 'users' }"
      >
        <svg
          class="nav-icon"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          viewBox="0 0 24 24"
          v-html="navIcon('user-management')"
        ></svg>
        <span>{{ $t("app.userManagement") }}</span>
      </RouterLink>

      <!-- 5) Company management -->
      <RouterLink
        v-if="hasCrmProject"
        :to="withSlug('/settings/accounts')"
        class="sidebar-nav-item"
        :class="{ active: $route.name === 'settings-accounts' }"
      >
        <svg
          class="nav-icon"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          viewBox="0 0 24 24"
          v-html="navIcon('crm-accounts')"
        ></svg>
        <span>{{ $t("app.crmAccounts") }}</span>
      </RouterLink>

      <div class="settings-divider" role="separator"></div>

      <!-- 6) Triggers. Shown to everyone: the screen's personal tab is each user's own, and the
           organisation tab inside it is what checks for a master. -->
      <RouterLink
        :to="withSlug('/settings/triggers')"
        class="sidebar-nav-item"
        :class="{ active: $route.name === 'settings-triggers' }"
      >
        <svg
          class="nav-icon"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          viewBox="0 0 24 24"
          v-html="actionIcon('zap')"
        ></svg>
        <span>{{ $t("app.triggerSettings") }}</span>
      </RouterLink>

      <!-- 7) Git integration -->
      <RouterLink
        v-if="authStore.isAdmin && !isStandalone"
        :to="withSlug('/settings/git')"
        class="sidebar-nav-item"
        :class="{ active: $route.name === 'settings-git' }"
      >
        <svg
          class="nav-icon"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          viewBox="0 0 24 24"
          v-html="actionIcon('git-branch')"
        ></svg>
        <span>{{ $t("app.gitIntegration") }}</span>
      </RouterLink>

      <!-- 8) Site widget -->
      <RouterLink
        v-if="canManageOrg && !isStandalone"
        :to="withSlug('/settings/widget')"
        class="sidebar-nav-item"
        :class="{ active: $route.name === 'settings-widget' }"
      >
        <svg
          class="nav-icon"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          viewBox="0 0 24 24"
          v-html="actionIcon('code')"
        ></svg>
        <span>{{ $t("app.widget") }}</span>
        <span class="nav-admin-tag">{{ $t("app.orgAdminTag") }}</span>
      </RouterLink>

      <!-- Org plugins (IST-60) -->
      <RouterLink
        v-if="canManageOrg"
        :to="withSlug('/settings/plugins')"
        class="sidebar-nav-item"
        :class="{ active: $route.name === 'settings-plugins' }"
      >
        <svg
          class="nav-icon"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          viewBox="0 0 24 24"
          v-html="actionIcon('puzzle')"
        ></svg>
        <span>{{ $t("app.plugins") }}</span>
        <span class="nav-admin-tag">{{ $t("app.orgAdminTag") }}</span>
      </RouterLink>

      <!-- 9) Mail -->
      <RouterLink
        v-if="canManageOrg && !isStandalone"
        :to="withSlug('/settings/email-templates')"
        class="sidebar-nav-item"
        :class="{ active: $route.name === 'settings-email-templates' }"
      >
        <svg
          class="nav-icon"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          viewBox="0 0 24 24"
          v-html="actionIcon('envelope-closed')"
        ></svg>
        <span>{{ $t("app.emailTemplateSettings") }}</span>
        <span class="nav-admin-tag">{{ $t("app.orgAdminTag") }}</span>
      </RouterLink>

      <RouterLink
        v-if="showAgentSettings"
        :to="withSlug('/settings/local-agent')"
        class="sidebar-nav-item"
        :class="{ active: $route.name === 'settings-local-agent' }"
      >
        <svg
          class="nav-icon"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          viewBox="0 0 24 24"
          v-html="actionIcon('bot')"
        ></svg>
        <span>{{ $t("agent.section.title") }}</span>
      </RouterLink>
    </nav>
  </div>
</template>

<script setup lang="ts">
import { computed, inject, nextTick, onMounted, ref, watch, type Ref } from "vue";
import { RouterLink } from "vue-router";
import { isStandalone } from "@/utils/standalone";
import { useAuthStore } from "@/stores/authStore";
import { useOrgStore } from "@/stores/orgStore";
import { useIssueStore } from "@/stores/issueStore";
import { isTauri } from "@/utils/tauri";
import { useRelayPairingStore } from "@/stores/relayPairingStore";
import { navIcon, actionIcon } from "@/utils/uiIcons";

const isTauriEnv = isTauri();
const authStore = useAuthStore();
const orgStore = useOrgStore();
const issueStore = useIssueStore();
const relayStore = useRelayPairingStore();
// The agent settings entry used to be `isTauri()` alone, which was right only while the desktop
// shell was the sole way to run an agent. A browser reaches one too, through the relay app, and
// this screen is where that connection is made — so gating it on Tauri hid the only entry point a
// browser user has. The second half is the server's feature flag (D6): a deployment that does not
// advertise the relay has nothing to offer a browser here.
const showAgentSettings = computed(() => isTauriEnv || relayStore.available);
// The CRM settings entries (company management and taxonomy) appear only with at least one CRM-template project.
const hasCrmProject = computed(() => issueStore.projects.some((p) => p.template === "crm"));
// Entries reachable through org-management rights (owner or the 'admin' org role). They carry the
// (Admin) tag so it is clear which menu items come from that rank rather than from the user role.
const canManageOrg = computed(() => authStore.isPlatformAdmin || orgStore.isOrgAdmin);

// Prefix the path with the active slug to build a slug-ful URL, falling back to the raw path when there's no slug.
const withSlug = (p: string) =>
  orgStore.activeSlug ? `/${orgStore.activeSlug}${p}` : p;

const props = defineProps<{ active?: boolean }>();
const emit = defineEmits<{ (e: "back"): void }>();

// Sidebar collapsed state — when collapsed, only the back arrow shows, centered.
const sidebarMode = inject<Ref<"open" | "collapsed" | "hidden">>(
  "sidebarMode",
  ref("open")
);
const isCollapsed = computed(() => sidebarMode.value === "collapsed");

const navEl = ref<HTMLElement | null>(null);
const ready = ref(false);

// Focus the nav itself, not its first link: a programmatic focus on the link draws a focus ring
// even after a mouse click, while Tab from here still lands on the first item.
const focusFirst = async () => {
  await nextTick();
  navEl.value?.focus({ preventScroll: true });
};

watch(
  () => props.active,
  (val) => {
    if (val) focusFirst();
  }
);

onMounted(() => {
  // Nothing else on this screen fetches it, and `showAgentSettings` cannot answer without it.
  // One-shot and silent inside the store, so opening settings repeatedly costs one request.
  if (!isTauriEnv) void relayStore.loadManifest();
  if (props.active) focusFirst();
  // enable transition on the next frame after first paint — prevents ping-pong on mount
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      ready.value = true;
    });
  });
});
</script>

<style scoped lang="scss">
.settings-panel {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  width: 100%;
  gap: var(--space-2);
  color: var(--sidebar-text-body);
  transform: translateX(100%);
  opacity: 0;
  pointer-events: none;
  will-change: transform, opacity;

  &.is-active {
    transform: translateX(0);
    opacity: 1;
    pointer-events: auto;
  }
}

.settings-back-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: none;
  padding: 6px;
  border-radius: var(--radius-md);
  color: var(--sidebar-text-body);
  font: inherit;
  cursor: pointer;
  flex-shrink: 0;

  &:hover {
    background: var(--sidebar-hover-bg);
    color: var(--sidebar-text-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--primary-400);
    outline-offset: 1px;
  }
}

/* (Admin) tag — marks the entries that org-management rights unlock. */
.nav-admin-tag {
  margin-left: auto;
  flex-shrink: 0;
  font-size: var(--text-xxs);
  font-weight: 600;
  line-height: 1.6;
  padding: 0 6px;
  border-radius: var(--radius-full);
  background: var(--sidebar-hover-bg);
  color: var(--sidebar-text-muted);
  opacity: 0.75;
}

/* Group divider */
.settings-divider {
  height: 1px;
  background: var(--sidebar-border);
  margin: 6px 10px;
  flex-shrink: 0;
}
</style>
