<template>
  <div class="org-switcher relative inline-block text-sm" :class="{ open }">
    <button
      class="flex items-center gap-2 px-[0.6rem] py-[0.4rem] bg-transparent border border-solid border-neutral-200 rounded-md cursor-pointer text-inherit hover:bg-neutral-50"
      title="조직 전환"
      :aria-haspopup="memberships.length > 1"
      :aria-expanded="open"
      @click="toggle"
    >
      <span class="inline-flex items-center justify-center w-6 h-6 rounded-full text-white font-semibold text-xs shrink-0 overflow-hidden" :style="{ backgroundColor: activeAvatarUrl ? 'transparent' : avatarColor }">
        <img v-if="activeAvatarUrl" :src="activeAvatarUrl" alt="" class="w-full h-full object-cover" />
        <template v-else>{{ initial }}</template>
      </span>
      <span class="font-medium">{{ activeName }}</span>
      <span v-if="memberships.length > 1" class="opacity-60 ml-1">▾</span>
    </button>

    <div v-if="open && memberships.length > 1" class="absolute top-full left-0 mt-1 min-w-[220px] bg-neutral-0 border border-solid border-neutral-100 rounded-md shadow-xl z-100 p-1" role="menu">
      <button
        v-for="m in memberships"
        :key="m.orgId"
        class="org-switcher-item"
        :class="{ active: m.orgId === activeOrgId }"
        role="menuitem"
        @click="select(m.orgId)"
      >
        <span class="inline-flex items-center justify-center w-6 h-6 rounded-full text-white font-semibold text-xs shrink-0 overflow-hidden" :style="{ backgroundColor: m.avatarUrl ? 'transparent' : orgColor(m) }">
          <img v-if="m.avatarUrl" :src="m.avatarUrl" alt="" class="w-full h-full object-cover" />
          <template v-else>{{ orgInitial(m) }}</template>
        </span>
        <span class="flex flex-col flex-1 min-w-0">
          <span class="font-medium">{{ m.name || m.slug }}</span>
          <span class="text-xs opacity-70"><template v-if="m.displayName">{{ m.displayName }} · </template>{{ m.standIn ? '마스터 대행 (플랫폼 관리자)' : roleLabel(m.orgRole) }}</span>
        </span>
        <span v-if="m.orgId === activeOrgId" class="text-primary">✓</span>
      </button>
      <div class="h-px bg-neutral-100 my-1" />
      <button class="org-switcher-item justify-center text-primary" @click="togglePinActive">
        {{ activePinned ? '✓ 로그인 시 이 조직으로 시작' : '로그인 시 이 조직으로 시작' }}
      </button>
      <button class="org-switcher-item justify-center text-primary" @click="goSelectOrg">
        조직 관리
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useOrgStore } from '@/stores/orgStore'

const router = useRouter()
const route = useRoute()
const orgStore = useOrgStore()

const open = ref(false)
const memberships = computed(() => orgStore.memberships)
const activeOrgId = computed(() => orgStore.activeOrgId)
const activeMembership = computed(() => orgStore.activeMembership)
const activeName = computed(() => activeMembership.value?.name || activeMembership.value?.slug || '—')
const initial = computed(() => (activeName.value[0] || '?').toUpperCase())
const activeAvatarUrl = computed(() => activeMembership.value?.avatarUrl || '')

// Org avatar color: a custom avatarColor wins, otherwise the orgId hash color.
function orgColor(m: { orgId: string; avatarColor?: string | null }): string {
  return m.avatarColor || colorOf(m.orgId)
}
function orgInitial(m: { name?: string; slug: string }): string {
  return ((m.name || m.slug || '?').charAt(0) || '?').toUpperCase()
}

const ROLE_LABEL: Record<string, string> = {
  owner: '소유자',
  admin: '관리자',
  member: '멤버',
  guest: '게스트',
}
function roleLabel(r: string): string {
  return ROLE_LABEL[r] || r
}

function colorOf(orgId: string): string {
  let h = 0
  for (let i = 0; i < orgId.length; i++) h = (h * 31 + orgId.charCodeAt(i)) >>> 0
  const hue = h % 360
  return `hsl(${hue} 60% 55%)`
}
const avatarColor = computed(() =>
  activeMembership.value ? orgColor(activeMembership.value) : '#999')

function toggle() {
  if (memberships.value.length <= 1) return
  open.value = !open.value
}

function select(orgId: string) {
  if (orgId !== activeOrgId.value) {
    const m = memberships.value.find(x => x.orgId === orgId)
    if (m) {
      orgStore.setActiveOrgId(orgId)
      // Navigate keeping the current screen — everything after the first segment, the old slug — under the new slug.
      const rest = route.fullPath.replace(/^\/[^/]+/, '')
      router.push(`/${m.slug}${rest || ''}`)
    }
  }
  open.value = false
}

// Whether the active org is pinned as the one to open at login.
const activePinned = computed(() => !!activeOrgId.value && orgStore.preferredOrgId === activeOrgId.value)
function togglePinActive() {
  if (!activeOrgId.value) return
  if (activePinned.value) orgStore.clearPreferredOrg()
  else orgStore.pinPreferredOrg(activeOrgId.value)
  open.value = false
}

function goSelectOrg() {
  open.value = false
  const slug = orgStore.activeSlug
  router.push(slug ? `/${slug}/settings/org` : '/settings/org')
}

function onDocClick(e: MouseEvent) {
  const target = e.target as HTMLElement
  if (!target.closest('.org-switcher')) open.value = false
}

onMounted(() => document.addEventListener('click', onDocClick))
onBeforeUnmount(() => document.removeEventListener('click', onDocClick))
</script>

<style scoped lang="scss">
.org-switcher-item {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  padding: 0.5rem 0.6rem;
  background: transparent;
  border: 0;
  border-radius: var(--radius-sm);
  cursor: pointer;
  text-align: left;
  color: inherit;

  &:hover { background: var(--neutral-50); }
  &.active { background: var(--primary-50); }
}
</style>
