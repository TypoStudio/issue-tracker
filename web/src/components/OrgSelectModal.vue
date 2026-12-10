<template>
  <div class="fixed inset-0 flex justify-center items-center z-[2100] p-8" style="background: rgba(26, 29, 36, 0.55)">
    <div class="bg-neutral-0 rounded-lg w-full max-w-[420px] max-h-[80vh] flex flex-col p-5 pb-4 shadow-xl" role="dialog" aria-modal="true">
      <h2 class="m-0 mb-1 text-lg font-bold text-neutral-800" v-drag-handle>{{ t('views.orgSelect.title') }}</h2>
      <p class="m-0 mb-4 text-sm text-neutral-500">{{ t('views.orgSelect.subtitle') }}</p>

      <ul class="list-none m-0 p-0 mb-3 overflow-y-auto flex flex-col gap-1">
        <li v-for="(m, i) in memberships" :key="m.orgId">
          <button
            type="button"
            class="org-select-item"
            :class="{ active: m.orgId === selectedId }"
            :ref="el => setItemRef(el, i)"
            @click="pick(m.orgId)"
          >
            <span class="inline-flex items-center justify-center w-7 h-7 rounded-full text-white font-semibold text-[0.8rem] shrink-0 overflow-hidden" :style="{ backgroundColor: m.avatarUrl ? 'transparent' : orgColor(m) }">
              <img v-if="m.avatarUrl" :src="m.avatarUrl" alt="" class="w-full h-full object-cover" />
              <template v-else>{{ orgInitial(m) }}</template>
            </span>
            <span class="flex flex-col flex-1 min-w-0">
              <span class="font-semibold">{{ m.name || m.slug }}</span>
              <span class="text-xs opacity-70"><span class="font-mono">{{ m.slug }}</span> · {{ m.standIn ? t('views.orgSelect.standIn') : roleLabel(m.orgRole) }}
                <span v-if="m.displayName" class="text-xs text-primary-600 font-semibold"> · {{ m.displayName }}</span>
              </span>
            </span>
            <span v-if="m.orgId === selectedId" class="text-primary font-bold">✓</span>
          </button>
        </li>
      </ul>

      <label class="flex items-center gap-2 text-sm text-neutral-600 cursor-pointer mb-4">
        <input type="checkbox" v-model="remember" class="cursor-pointer" />
        <span>{{ t('views.orgSelect.remember') }}</span>
      </label>

      <button type="button" class="btn btn-primary w-full" :disabled="!selectedId" @click="confirm">
        {{ t('views.orgSelect.continue') }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { OrgMembership, OrgRole } from '@/stores/orgStore'
import { useModalDismiss } from '@/composables/useModalDismiss'

const { t } = useI18n()
const props = defineProps<{ memberships: OrgMembership[] }>()
const emit = defineEmits<{ select: [orgId: string, remember: boolean] }>()

// Picking an org is mandatory, so ESC doesn't close this. It merely holds modalStack to block lower ESC handlers.
useModalDismiss({ onClose: () => {}, canDismiss: () => false })

const selectedId = ref<string | null>(props.memberships[0]?.orgId ?? null)
const remember = ref(false)

const ROLE_KEYS = ['owner', 'admin', 'member', 'guest']
function roleLabel(r: OrgRole): string {
  return ROLE_KEYS.includes(r) ? t(`views.orgSelect.roles.${r}`) : r
}

// The same deterministic color hash OrgSwitcher uses — the fallback when there's no custom color.
function colorOf(orgId: string): string {
  let h = 0
  for (let i = 0; i < orgId.length; i++) h = (h * 31 + orgId.charCodeAt(i)) >>> 0
  const hue = h % 360
  return `hsl(${hue} 60% 55%)`
}
// Org avatar color: a custom avatarColor wins, otherwise the hash color.
function orgColor(m: OrgMembership): string {
  return m.avatarColor || colorOf(m.orgId)
}
function orgInitial(m: OrgMembership): string {
  return ((m.name || m.slug || '?').charAt(0) || '?').toUpperCase()
}

// Clicking the already-selected entry proceeds immediately — a second click means continue
function pick(orgId: string) {
  if (selectedId.value === orgId) { confirm(); return }
  selectedId.value = orgId
}

function confirm() {
  if (!selectedId.value) return
  emit('select', selectedId.value, remember.value)
}

// Keyboard navigation: up/down moves the highlight, Enter continues with it.
const itemRefs = ref<HTMLElement[]>([])
function setItemRef(el: unknown, i: number) {
  if (el instanceof HTMLElement) itemRefs.value[i] = el
}

function move(delta: number) {
  const list = props.memberships
  if (!list.length) return
  const cur = list.findIndex(m => m.orgId === selectedId.value)
  const next = (cur + delta + list.length) % list.length
  selectedId.value = list[next]?.orgId ?? null
  itemRefs.value[next]?.scrollIntoView({ block: 'nearest' })
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') { e.preventDefault(); move(1) }
  else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) }
  else if (e.key === 'Enter') { e.preventDefault(); confirm() }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<style scoped lang="scss">
.org-select-item {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  width: 100%;
  padding: 0.6rem 0.7rem;
  background: transparent;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  cursor: pointer;
  text-align: left;
  color: inherit;

  &:hover { background: var(--neutral-50); }
  &.active {
    background: var(--primary-50);
    border-color: var(--primary-500);
  }
}
</style>
