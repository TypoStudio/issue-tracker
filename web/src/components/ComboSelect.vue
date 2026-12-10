<template>
  <div class="relative min-w-0" :class="chip ? 'inline-flex' : 'inline-block'" ref="rootEl">
    <!-- chip mode: the pill itself is the trigger (like the status picker in the issue list — no outer bordered box) -->
    <button
      v-if="chip"
      ref="triggerEl"
      type="button"
      class="combo-chip-trigger"
      :class="[disabled ? 'cursor-not-allowed opacity-60' : '', flat ? 'is-flat' : '']"
      :disabled="disabled"
      :style="!flat && selected ? chipStyle(selected.chipTone) : {}"
      @click.stop="toggle"
    >
      <svg
        v-if="selected?.icon || icon"
        class="shrink-0"
        fill="none" stroke="currentColor" stroke-width="2"
        stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"
        width="13" height="13" aria-hidden="true"
        v-html="actionIcon(selected?.icon || icon || '')"
      ></svg>
      <span class="combo-chip-label min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{{ selected ? selected.label : (placeholder || t('common.select')) }}</span>
      <svg
        v-if="!disabled"
        class="opacity-65 shrink-0"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
        stroke-linecap="round"
        stroke-linejoin="round"
        viewBox="0 0 24 24"
        width="10"
        height="10"
        v-html="actionIcon('chevron-down')"
      ></svg>
    </button>
    <button v-else type="button" class="value-btn" :class="disabled ? 'cursor-not-allowed opacity-70' : ''" :disabled="disabled" @click.stop="toggle">
      <template v-if="selected">
        <span v-if="selected.dot" class="w-2.5 h-2.5 rounded-sm shrink-0" :style="{ background: selected.dot }"></span>
        <span v-if="selected.chipTone" class="combo-chip" :style="chipStyle(selected.chipTone)">{{ selected.label }}</span>
        <span v-else class="flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{{ selected.label }}</span>
      </template>
      <span v-else class="flex-1 text-neutral-400">{{ placeholder || t('common.select') }}</span>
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
    <Teleport to="body">
      <div v-if="open" ref="menu" class="combo-dropdown" :style="menuStyle" @click.stop>
        <input
          v-if="showSearch"
          ref="searchRef"
          v-model="query"
          class="combo-search"
          :placeholder="t('common.search')"
          @keydown="onKeydown"
        />
        <div class="combo-list">
          <button
            v-for="(o, i) in filteredOptions"
            :key="o.value"
            type="button"
            class="dropdown-item"
            :class="{ selected: o.value === modelValue, disabled: o.disabled, highlight: i === idx }"
            :disabled="o.disabled"
            @click="select(o)"
          >
            <svg
              v-if="o.icon"
              class="shrink-0 opacity-70"
              fill="none" stroke="currentColor" stroke-width="2"
              stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"
              width="13" height="13" aria-hidden="true"
              v-html="actionIcon(o.icon)"
            ></svg>
            <span v-if="o.dot" class="w-2.5 h-2.5 rounded-sm shrink-0" :style="{ background: o.dot }"></span>
            <span v-if="o.chipTone" class="combo-chip" :style="chipStyle(o.chipTone)">{{ o.label }}</span>
            <span v-else class="flex-1 min-w-0 overflow-hidden text-ellipsis">{{ o.label }}</span>
            <svg
              v-if="o.value === modelValue"
              class="text-primary shrink-0 ml-auto"
              fill="none"
              stroke="currentColor"
              stroke-width="2.5"
              stroke-linecap="round"
              stroke-linejoin="round"
              viewBox="0 0 24 24"
              width="13"
              height="13"
              v-html="actionIcon('check')"
            ></svg>
          </button>
          <div v-if="!filteredOptions.length" class="combo-empty">{{ t('common.noResults') }}</div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, nextTick, onBeforeUnmount, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { actionIcon } from '@/utils/uiIcons'
import { claimOpenMenu, releaseOpenMenu } from '@/utils/singleOpenMenu'

const { t } = useI18n()

export interface ComboOption {
  value: string
  label: string
  disabled?: boolean
  dot?: string       // color dot (a team color, say)
  chipTone?: string  // chip tone (a role, say) — a key of CHIP_TONE below
  icon?: string      // leading icon (a key of actionIcon) — also shown on the chip trigger when selected
}

// Chip tone → background and text color tokens. Same colors as role-badge / .role-*.
const NEUTRAL_TONE = { bg: 'var(--neutral-100)', fg: 'var(--neutral-600)' }
const CHIP_TONE: Record<string, { bg: string; fg: string }> = {
  primary: { bg: 'var(--primary-50)', fg: 'var(--primary-600)' },
  warning: { bg: 'var(--warning-light)', fg: 'var(--warning-dark)' },
  neutral: NEUTRAL_TONE,
  purple: { bg: 'var(--purple-light)', fg: 'var(--purple-dark)' },
  danger: { bg: 'var(--danger-light)', fg: 'var(--danger-dark)' },
  success: { bg: 'var(--success-light)', fg: 'var(--success-dark)' },
  info: { bg: 'var(--info-light)', fg: 'var(--info-dark)' },
}
function chipStyle(tone?: string): Record<string, string> {
  const t = (tone && CHIP_TONE[tone]) || NEUTRAL_TONE
  return { background: t.bg, color: t.fg }
}

const props = withDefaults(defineProps<{
  modelValue: string
  options: ComboOption[]
  disabled?: boolean
  placeholder?: string
  chip?: boolean
  /** Leading icon (a key of actionIcon) on the chip trigger — what the picker is for, before its value. */
  icon?: string
  /** Chip with no fill: the trigger reads as text until hovered. For rows of pickers where a
   *  filled pill each would be louder than the thing being picked. */
  flat?: boolean
  // true: always show the search input / false: never / unset: automatic, based on an option-count threshold
  searchable?: boolean
  /** Hits a parent fetched for the current query (see `search`). Listed after the local matches and
   *  never re-filtered: they matched on values the label does not carry — a masked phone number
   *  cannot contain the digits that found it. */
  extraOptions?: ComboOption[]
}>(), { disabled: false, placeholder: '', chip: false, flat: false })

const emit = defineEmits<{ 'update:modelValue': [value: string]; search: [query: string] }>()

const open = ref(false)
const rootEl = ref<HTMLElement | null>(null)
const triggerEl = ref<HTMLButtonElement | null>(null)
const menu = ref<HTMLElement | null>(null)
const menuStyle = ref<Record<string, string>>({})

// Show the search input only past a certain number of options — on a short list it's just noise.
const SEARCH_THRESHOLD = 7
const query = ref('')
const idx = ref(-1)
const searchRef = ref<HTMLInputElement | null>(null)
const showSearch = computed(() => props.searchable ?? props.options.length >= SEARCH_THRESHOLD)
const filteredOptions = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return props.options
  const local = props.options.filter(o => o.label.toLowerCase().includes(q))
  return props.extraOptions?.length ? [...local, ...props.extraOptions] : local
})

const selected = computed(() => props.options.find(o => o.value === props.modelValue) || null)

// Compute fixed coordinates from the button's position — teleporting to body keeps it from being clipped by a modal's or table's overflow.
const updatePosition = () => {
  const el = rootEl.value
  if (!el) return
  const r = el.getBoundingClientRect()
  const spaceBelow = window.innerHeight - r.bottom
  const openUp = spaceBelow < 260 && r.top > spaceBelow
  menuStyle.value = {
    position: 'fixed',
    left: `${Math.round(r.left)}px`,
    minWidth: `${Math.round(r.width)}px`,
    maxWidth: '320px',
    ...(openUp
      ? { bottom: `${Math.round(window.innerHeight - r.top + 4)}px` }
      : { top: `${Math.round(r.bottom + 4)}px` }),
  }
}

const toggle = () => {
  if (props.disabled) return
  open.value = !open.value
  if (open.value) {
    // Only one menu at a time. They teleport to the body, so two open at once are two floating
    // lists with nothing tying either to the control it belongs to — and the outside-click handler
    // does not fire for a click on another picker's trigger.
    claimOpenMenu(close)
    query.value = ''
    idx.value = -1
    updatePosition()
    if (showSearch.value) nextTick(() => searchRef.value?.focus())
  }
}
const close = () => {
  open.value = false
  releaseOpenMenu(close)
}

onBeforeUnmount(() => releaseOpenMenu(close))
const select = (o: ComboOption) => {
  if (o.disabled) return
  if (o.value !== props.modelValue) emit('update:modelValue', o.value)
  close()
}

// `search` lets a parent answer the typed query with options of its own (extraOptions). Emitted on
// every change, including the reset to '' when the menu opens, so the parent can drop stale hits.
watch(query, (v) => { idx.value = -1; emit('search', v); if (open.value) nextTick(updatePosition) })

const onKeydown = (e: KeyboardEvent) => {
  const list = filteredOptions.value
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    idx.value = Math.min(idx.value + 1, list.length - 1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    idx.value = Math.max(idx.value - 1, 0)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const o = list[idx.value] ?? (list.length === 1 ? list[0] : undefined)
    if (o) select(o)
  } else if (e.key === 'Escape') {
    e.stopPropagation()
    close()
  }
}

const onReposition = () => { if (open.value) updatePosition() }
const onDocClick = (e: MouseEvent) => {
  if (!open.value) return
  const el = (e.target as HTMLElement) || null
  if (el && ((rootEl.value && rootEl.value.contains(el)) || (menu.value && menu.value.contains(el)))) return
  close()
}
watch(open, (v) => {
  if (v) {
    document.addEventListener('click', onDocClick)
    window.addEventListener('scroll', onReposition, true)
    window.addEventListener('resize', onReposition)
  } else {
    document.removeEventListener('click', onDocClick)
    window.removeEventListener('scroll', onReposition, true)
    window.removeEventListener('resize', onReposition)
  }
})
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick)
  window.removeEventListener('scroll', onReposition, true)
  window.removeEventListener('resize', onReposition)
})

// Tab moves into pickers from elsewhere; without this there is nothing to move to.
defineExpose({ focus: () => triggerEl.value?.focus() })
</script>

<style scoped lang="scss">
/* chip trigger — the pill itself is the button, with no outer bordered box. */
.combo-chip-trigger.is-flat {
  background: transparent;
  color: var(--neutral-500);
  font-weight: 500;
  border-radius: var(--radius-md);
  max-width: 11rem;

  &:hover:not(:disabled) { background: var(--neutral-100); color: var(--neutral-700); }
  &:focus-visible { background: var(--neutral-100); color: var(--neutral-700); }
}

.combo-chip-trigger {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: none;
  padding: 2px 8px 2px 10px;
  border-radius: var(--radius-full);
  font: inherit;
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.7;
  white-space: nowrap;
  cursor: pointer;
  background: var(--neutral-100);
  color: var(--neutral-600);
  transition: filter 0.1s;
  &:hover:not(:disabled) { filter: brightness(0.96); }
}

.value-btn {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  box-sizing: border-box;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--neutral-200);
  background: var(--neutral-0);
  border-radius: var(--radius-md);
  font: inherit;
  font-size: var(--text-sm);
  color: var(--neutral-800);
  transition: border-color 0.1s, background 0.1s, box-shadow 0.1s;
  width: 100%;
  text-align: left;
  cursor: pointer;

  &:hover:not(:disabled) { border-color: var(--neutral-300); background: var(--neutral-25); }
  &:focus-visible { outline: none; border-color: var(--primary-400); box-shadow: 0 0 0 3px rgba(var(--primary-rgb), 0.12); }
}

.combo-chip {
  display: inline-block;
  padding: 1px 8px;
  border-radius: var(--radius-full);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.7;
  white-space: nowrap;
}

.combo-dropdown {
  /* position/top/left/width are set by the component as an inline fixed style — it teleports to body */
  z-index: 11000;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-xl);
  padding: 4px;
  animation: fadeIn 0.12s;
}
/* The search input stays put; only the list scrolls */
.combo-list { max-height: 240px; overflow-y: auto; }
.combo-search {
  box-sizing: border-box;
  width: 100%;
  height: 30px;
  padding: 0 8px;
  margin-bottom: 4px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  font: inherit;
  font-size: var(--text-sm);
  color: var(--neutral-800);
  outline: none;
}
.combo-search:focus { border-color: var(--primary-400); box-shadow: 0 0 0 3px rgba(var(--primary-rgb), 0.12); }
.combo-empty { padding: 8px; text-align: center; font-size: var(--text-xs); color: var(--neutral-400); }
.dropdown-item.highlight { background: var(--neutral-50); }
@keyframes fadeIn {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: translateY(0); }
}
</style>
