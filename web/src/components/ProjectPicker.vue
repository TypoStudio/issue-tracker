<template>
  <div class="relative inline-block min-w-0" :class="{ 'opacity-70': disabled }">
    <button
      ref="btn"
      type="button"
      class="value-btn flex items-center gap-2 h-8 box-border px-2.5 border border-solid border-neutral-200 bg-neutral-0 rounded-md text-sm text-neutral-800 w-full text-left transition-[border-color,background,box-shadow] duration-100"
      :class="disabled ? 'cursor-not-allowed' : 'hover:border-neutral-300 hover:bg-neutral-25 focus-visible:outline-none focus-visible:border-primary-400 focus-visible:shadow-[0_0_0_3px_rgba(var(--primary-rgb),0.12)]'"
      :disabled="disabled"
      @click.stop="toggle"
    >
      <span v-if="selected" class="flex items-center gap-1.5 text-sm text-neutral-800 font-medium">
        <svg v-if="selected.confidential" class="shrink-0" :style="{ color: selected.color }" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('lock')"></svg>
        <svg v-else-if="selected.template === 'crm'" class="shrink-0" :style="{ color: selected.color }" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="navIcon('crm')"></svg>
        <svg v-else-if="isGuide(selected)" class="shrink-0" :style="{ color: selected.color }" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('rocket')"></svg>
        <span v-else class="w-2.5 h-2.5 rounded-sm shrink-0" :style="{ background: selected.color }"></span>
        {{ selected.name }}
        <span v-if="counts && selected.id in counts" class="chip-count">{{ counts[selected.id] }}</span>
      </span>
      <span v-else-if="selectedExtra" class="flex items-center gap-1.5 text-sm text-neutral-800 font-medium">
        <svg
          class="text-neutral-500 shrink-0"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          viewBox="0 0 24 24"
          width="14"
          height="14"
          v-html="actionIcon(selectedExtra.icon || 'folder')"
        ></svg>
        {{ selectedExtra.name }}
        <span v-if="counts && selectedExtra.id in counts" class="chip-count">{{ counts[selectedExtra.id] }}</span>
      </span>
      <span v-else-if="allOption" class="flex items-center gap-1.5 text-sm text-neutral-600">
        <svg
          class="text-neutral-500 shrink-0"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          viewBox="0 0 24 24"
          width="14"
          height="14"
          v-html="actionIcon(allIcon)"
        ></svg>
        {{ allLabel || t('views.issueRegisterModal.placeholder.select') }}
        <span v-if="counts && '' in counts" class="chip-count">{{ counts[''] }}</span>
      </span>
      <span v-else class="text-neutral-400">{{ placeholder || t('views.issueRegisterModal.placeholder.select') }}</span>
      <svg
        v-if="!disabled"
        class="opacity-40 ml-auto shrink-0"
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
    </button>
    <!-- Teleported to body and positioned fixed: inside a scrolling panel (the doc form) an
         absolutely positioned menu gets clipped by the panel's overflow. -->
    <Teleport to="body">
    <div v-if="open" ref="menu" class="dropdown fixed z-[9999] min-w-[200px] max-h-[240px] overflow-y-auto bg-neutral-0 border border-solid border-neutral-100 rounded-lg shadow-xl p-1" :style="menuStyle" @click.stop>
      <button
        v-if="allOption"
        type="button"
        class="dropdown-item"
        :class="{ selected: modelValue === '' }"
        @click="select('')"
      >
        <svg
          class="text-neutral-500 shrink-0"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          viewBox="0 0 24 24"
          width="14"
          height="14"
          v-html="actionIcon(allIcon)"
        ></svg>
        <span class="flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{{ allLabel || t('views.issueRegisterModal.placeholder.select') }}</span>
        <span v-if="counts && '' in counts" class="chip-count">{{ counts[''] }}</span>
      </button>
      <button
        v-for="o in extraOptions"
        :key="o.id"
        type="button"
        class="dropdown-item"
        :class="{ selected: modelValue === o.id }"
        @click="select(o.id)"
      >
        <svg
          class="text-neutral-500 shrink-0"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          viewBox="0 0 24 24"
          width="14"
          height="14"
          v-html="actionIcon(o.icon || 'folder')"
        ></svg>
        <span class="flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{{ o.name }}</span>
        <span v-if="counts && o.id in counts" class="chip-count">{{ counts[o.id] }}</span>
      </button>
      <button
        v-for="p in projects"
        :key="p.id"
        type="button"
        class="dropdown-item"
        :class="{ selected: modelValue === p.id }"
        @click="select(p.id)"
      >
        <svg v-if="p.confidential" class="shrink-0" :style="{ color: p.color }" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('lock')"></svg>
        <svg v-else-if="p.template === 'crm'" class="shrink-0" :style="{ color: p.color }" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="navIcon('crm')"></svg>
        <svg v-else-if="isGuide(p)" class="shrink-0" :style="{ color: p.color }" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('rocket')"></svg>
        <span v-else class="flex items-center justify-center w-3.5 shrink-0"><span class="w-2.5 h-2.5 rounded-sm" :style="{ background: p.color }"></span></span>
        <span class="flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{{ p.name }}</span>
        <span v-if="counts && p.id in counts" class="chip-count">{{ counts[p.id] }}</span>
      </button>
      <div v-if="projects.length === 0 && !allOption && !extraOptions.length" class="px-2.5 py-2 text-sm text-neutral-500 text-center whitespace-nowrap">{{ emptyLabel || t('views.projectPicker.empty') }}</div>
    </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, nextTick, onBeforeUnmount, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Project } from '@/types/issue'
import { actionIcon, navIcon } from '@/utils/uiIcons'

const props = withDefaults(defineProps<{
  modelValue: string
  projects: Project[]
  disabled?: boolean
  placeholder?: string
  allOption?: boolean
  allLabel?: string
  // Icon key for the "all" entry — 'folder' fits an all-projects tab, but callers where that slot
  // means something else (docs uses it for the org space) can override it.
  allIcon?: string
  // Non-project entries listed above the projects (docs uses it for the org space).
  extraOptions?: { id: string; name: string; icon?: string }[]
  counts?: Record<string, number>
  emptyLabel?: string
}>(), { disabled: false, placeholder: '', allOption: false, allLabel: '', allIcon: 'folder', extraOptions: () => [], emptyLabel: '' })

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const { t } = useI18n()
const open = ref(false)
const menu = ref<HTMLElement | null>(null)

// The "시작하기" (GUIDE) sample project — same test as SettingsView. Shown with a color-tinted icon, as CRM projects are.
const isGuide = (p: Project): boolean => p.prefix === 'GUIDE' || p.name === '시작하기'

const selected = computed(() => props.projects.find(p => p.id === props.modelValue) || null)
const selectedExtra = computed(() => props.extraOptions.find(o => o.id === props.modelValue) || null)

// Menu placement. It is wider than the button, so it can run past the right edge of the viewport
// (header slot) or past the bottom (a picker low on the page) — flip on either axis.
// Hidden until measured, so the corrected position never flashes.
const btn = ref<HTMLElement | null>(null)
const menuPos = ref<{ top: number; left: number } | null>(null)
const menuStyle = computed(() =>
  menuPos.value
    ? { top: `${menuPos.value.top}px`, left: `${menuPos.value.left}px` }
    : { top: '0px', left: '0px', visibility: 'hidden' as const }
)
const placeMenu = async () => {
  menuPos.value = null
  await nextTick()
  const b = btn.value?.getBoundingClientRect()
  const m = menu.value?.getBoundingClientRect()
  if (!b || !m) return
  const left = Math.max(8, Math.min(b.left, window.innerWidth - m.width - 8))
  const below = b.bottom + 4
  const top = below + m.height > window.innerHeight - 8 ? Math.max(8, b.top - 4 - m.height) : below
  menuPos.value = { top, left }
}
const toggle = async () => {
  if (props.disabled) return
  open.value = !open.value
  if (open.value) await placeMenu()
}
const close = () => { open.value = false }
const select = (id: string) => {
  emit('update:modelValue', id)
  close()
}

const onDocClick = (e: MouseEvent) => {
  if (!open.value) return
  const el = (e.target as HTMLElement) || null
  if (el && menu.value && menu.value.contains(el)) return
  close()
}
// The menu is fixed-positioned, so scrolling or resizing would leave it detached from the button.
// Scrolling the menu's own list is not the page moving under it, though — closing on that made a
// long project list impossible to scroll.
const onWindowScroll = (e: Event) => {
  const target = e.target as Node | null
  if (target && menu.value && (menu.value === target || menu.value.contains(target))) return
  close()
}
const bindWindow = (on: boolean) => {
  const fn = on ? window.addEventListener.bind(window) : window.removeEventListener.bind(window)
  fn('scroll', onWindowScroll, true)
  fn('resize', close)
}
watch(open, (v) => {
  if (v) document.addEventListener('click', onDocClick)
  else document.removeEventListener('click', onDocClick)
  bindWindow(v)
})
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick)
  bindWindow(false)
})
</script>

<style scoped lang="scss">
.chip-count {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: 500;
  background: var(--neutral-100);
  padding: 0 6px;
  border-radius: var(--radius-full);
  color: var(--neutral-500);
  flex-shrink: 0;
}
.dropdown { animation: fadeIn 0.12s; }
@keyframes fadeIn {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: translateY(0); }
}
</style>
