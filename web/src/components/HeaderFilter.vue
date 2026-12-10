<template>
  <!-- headless: only the teleported popup, anchored to an external trigger element -->
  <Teleport v-if="headless" to="body">
    <div v-if="open" class="hf-overlay" @click="emit('update:open', false)" />
    <div
      v-if="open"
      class="hf-dropdown hf-dropdown-fixed"
      :style="{ top: teleportPos.top + 'px', left: teleportPos.left + 'px', minWidth: teleportPos.minWidth + 'px', maxHeight: teleportPos.maxHeight + 'px' }"
      @click.stop
    >
      <div v-if="searchable" class="hf-search-wrap">
        <input
          ref="searchInputRef"
          class="hf-search"
          :placeholder="searchPlaceholder"
          :value="query"
          @input="query = ($event.target as HTMLInputElement).value"
          @click.stop
          @keydown="onKeydown"
        />
        <button
          type="button"
          class="hf-search-clear"
          :title="query ? t('views.headerFilter.clearSearch') : t('views.headerFilter.clearFilter')"
          @click.stop="onClear"
        >&times;</button>
      </div>
      <button
        v-for="(opt, i) in filteredOptions"
        :key="opt.value"
        class="hf-item"
        :class="{ selected: isSelected(opt.value), active: i === activeIdx, 'hf-item-multi': multiple }"
        @click="toggleOption(opt.value)"
      >
        <slot name="item" :opt="opt" :selected="isSelected(opt.value)" :active="i === activeIdx">
          <span v-if="opt.tone" class="pill" :class="opt.tone">{{ opt.label }}</span>
          <template v-else>{{ opt.label }}</template>
        </slot>
        <span v-if="multiple" class="hf-check" :class="{ 'is-on': isSelected(opt.value) }" aria-hidden="true">
          <svg v-if="isSelected(opt.value)" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" v-html="actionIcon('check')"></svg>
        </span>
      </button>
    </div>
  </Teleport>

  <!-- embedded: wrap with trigger + popup (existing behavior) -->
  <div v-else ref="wrapRef" class="hf-wrap" @click.stop>
    <slot name="trigger" :toggle="toggle" :open="open" :is-active="isActive" :selected-count="selectedCount">
      <button
        ref="btnRef"
        class="hf-btn"
        :class="{ active: isActive, 'hf-btn-compact': compact }"
        :title="title"
        @click.stop="toggle"
      >
        <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" :width="compact ? 11 : 13" :height="compact ? 11 : 13" v-html="actionIcon('filter')"></svg>
        <template v-if="!compact">
          <slot name="label">{{ title }}</slot>
          <template v-if="selectedCount"> ({{ selectedCount }})</template>
        </template>
      </button>
    </slot>

    <template v-if="teleport">
      <Teleport to="body">
        <div
          v-if="open"
          class="hf-dropdown hf-dropdown-fixed"
          :style="{ top: teleportPos.top + 'px', left: teleportPos.left + 'px', minWidth: teleportPos.minWidth + 'px', maxHeight: teleportPos.maxHeight + 'px' }"
          @click.stop
        >
          <div v-if="searchable" class="hf-search-wrap">
            <input
              ref="searchInputRef"
              class="hf-search"
              :placeholder="searchPlaceholder"
              :value="query"
              @input="query = ($event.target as HTMLInputElement).value"
              @click.stop
              @keydown="onKeydown"
            />
            <button
              type="button"
              class="hf-search-clear"
              :title="query ? t('views.headerFilter.clearSearch') : t('views.headerFilter.clearFilter')"
              @click.stop="onClear"
            >&times;</button>
          </div>
          <button
            v-for="(opt, i) in filteredOptions"
            :key="opt.value"
            class="hf-item"
            :class="{ selected: isSelected(opt.value), active: i === activeIdx, 'hf-item-multi': multiple }"
            @click="toggleOption(opt.value)"
          >
            <slot name="item" :opt="opt" :selected="isSelected(opt.value)" :active="i === activeIdx">
              <span v-if="opt.tone" class="pill" :class="opt.tone">{{ opt.label }}</span>
              <template v-else>{{ opt.label }}</template>
            </slot>
            <span v-if="multiple" class="hf-check" :class="{ 'is-on': isSelected(opt.value) }" aria-hidden="true">
              <svg v-if="isSelected(opt.value)" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" v-html="actionIcon('check')"></svg>
            </span>
          </button>
        </div>
      </Teleport>
    </template>
    <template v-else>
      <div v-if="open" class="hf-dropdown" :class="{ 'hf-dropdown-end': alignEnd }" @click.stop>
        <div v-if="searchable" class="hf-search-wrap">
          <input
            ref="searchInputRef"
            class="hf-search"
            :placeholder="searchPlaceholder"
            :value="query"
            @input="query = ($event.target as HTMLInputElement).value"
            @click.stop
            @keydown="onKeydown"
          />
          <button
            type="button"
            class="hf-search-clear"
            :title="query ? t('views.headerFilter.clearSearch') : t('views.headerFilter.clearFilter')"
            @click.stop="onClear"
          >&times;</button>
        </div>
        <button
          v-for="(opt, i) in filteredOptions"
          :key="opt.value"
          class="hf-item"
          :class="{ selected: isSelected(opt.value), active: i === activeIdx, 'hf-item-multi': multiple }"
          @click="toggleOption(opt.value)"
        >
          <slot name="item" :opt="opt" :selected="isSelected(opt.value)" :active="i === activeIdx">
            <span v-if="opt.tone" class="pill" :class="opt.tone">{{ opt.label }}</span>
            <template v-else>{{ opt.label }}</template>
          </slot>
          <span v-if="multiple" class="hf-check" :class="{ 'is-on': isSelected(opt.value) }" aria-hidden="true">
            <svg v-if="isSelected(opt.value)" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" v-html="actionIcon('check')"></svg>
          </span>
        </button>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { actionIcon } from '@/utils/uiIcons'
const { t } = useI18n()

interface Option {
  value: string
  label: string
  tone?: string
  color?: string
  teamId?: string
}

const props = withDefaults(defineProps<{
  modelValue: string | string[]
  options: Option[]
  multiple?: boolean
  open: boolean
  title?: string
  searchPlaceholder?: string
  filterFn?: (opt: Option, query: string) => boolean
  compact?: boolean
  alignEnd?: boolean
  teleport?: boolean
  searchable?: boolean
  // headless mode: only the popup is rendered, anchored to an external element.
  // The caller owns the trigger and decides when to open the dropdown.
  headless?: boolean
  anchor?: HTMLElement | null
}>(), {
  multiple: false,
  title: '',
  searchPlaceholder: '',
  compact: false,
  alignEnd: false,
  teleport: false,
  searchable: true,
  headless: false,
  anchor: null,
})

const emit = defineEmits<{
  'update:modelValue': [value: string | string[]]
  'update:open': [value: boolean]
}>()

const query = ref('')
const activeIdx = ref(-1)
const searchInputRef = ref<HTMLInputElement | null>(null)
const btnRef = ref<HTMLButtonElement | null>(null)
const wrapRef = ref<HTMLElement | null>(null)
const teleportPos = ref({ top: 0, left: 0, minWidth: 0, maxHeight: 220 })

const updateTeleportPos = () => {
  // headless mode anchors to an externally-owned trigger element;
  // embedded teleport mode anchors to this component's own button.
  const el: HTMLElement | null = props.headless ? props.anchor ?? null : (btnRef.value || wrapRef.value)
  if (!el) return
  const rect = el.getBoundingClientRect()
  const dropW = 130
  const desiredMax = 220
  const margin = 16
  const spaceBelow = window.innerHeight - rect.bottom - margin
  const spaceAbove = rect.top - margin
  // prefer below; flip above only when below is too small AND above has more room
  if (spaceBelow >= desiredMax || spaceBelow >= spaceAbove) {
    teleportPos.value = {
      top: rect.bottom + 4,
      left: props.alignEnd ? rect.right - dropW : rect.left,
      minWidth: dropW,
      maxHeight: Math.max(120, Math.min(desiredMax, spaceBelow)),
    }
  } else {
    const h = Math.max(120, Math.min(desiredMax, spaceAbove))
    teleportPos.value = {
      top: rect.top - h - 4,
      left: props.alignEnd ? rect.right - dropW : rect.left,
      minWidth: dropW,
      maxHeight: h,
    }
  }
}

onMounted(() => {
  if (props.teleport || props.headless) {
    window.addEventListener('scroll', updateTeleportPos, true)
    window.addEventListener('resize', updateTeleportPos)
  }
})
onUnmounted(() => {
  if (props.teleport || props.headless) {
    window.removeEventListener('scroll', updateTeleportPos, true)
    window.removeEventListener('resize', updateTeleportPos)
  }
})

const isActive = computed(() => {
  if (Array.isArray(props.modelValue)) return props.modelValue.length > 0
  return !!props.modelValue
})

const selectedCount = computed(() => {
  if (Array.isArray(props.modelValue)) return props.modelValue.length
  return props.modelValue ? 1 : 0
})

const filteredOptions = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return props.options
  if (props.filterFn) return props.options.filter((o) => props.filterFn!(o, q))
  return props.options.filter((o) => (o.label || '').toLowerCase().includes(q) || (o.value || '').toLowerCase().includes(q))
})

const isSelected = (v: string) => {
  if (Array.isArray(props.modelValue)) return props.modelValue.includes(v)
  return props.modelValue === v
}

const toggleOption = (v: string) => {
  if (props.multiple) {
    const cur = Array.isArray(props.modelValue) ? [...props.modelValue] : []
    const idx = cur.indexOf(v)
    if (idx >= 0) cur.splice(idx, 1)
    else cur.push(v)
    emit('update:modelValue', cur)
  } else {
    emit('update:modelValue', v)
    emit('update:open', false)
  }
}

const toggle = () => emit('update:open', !props.open)

const onClear = () => {
  if (query.value) { query.value = ''; return }
  if (Array.isArray(props.modelValue)) emit('update:modelValue', [])
  else emit('update:modelValue', '')
}

const onKeydown = (e: KeyboardEvent) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); activeIdx.value = Math.min(filteredOptions.value.length - 1, activeIdx.value + 1) }
  else if (e.key === 'ArrowUp') { e.preventDefault(); activeIdx.value = Math.max(0, activeIdx.value - 1) }
  else if (e.key === 'Enter') {
    if (activeIdx.value >= 0 && activeIdx.value < filteredOptions.value.length) {
      toggleOption(filteredOptions.value[activeIdx.value]!.value)
    }
  } else if (e.key === 'Escape') {
    emit('update:open', false)
  }
}

// outside click for embedded mode (headless mode uses overlay div instead)
const onDocClick = (e: MouseEvent) => {
  if (!props.open || props.headless) return
  const target = e.target as Node
  if (wrapRef.value && !wrapRef.value.contains(target)) emit('update:open', false)
}

onMounted(() => document.addEventListener('click', onDocClick))
onUnmounted(() => document.removeEventListener('click', onDocClick))

watch(() => props.open, async (v) => {
  if (v) {
    query.value = ''
    activeIdx.value = -1
    await nextTick()
    if (props.teleport || props.headless) updateTeleportPos()
    if (props.searchable) searchInputRef.value?.focus()
  }
})
</script>

<style scoped>
.hf-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.hf-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  font-size: var(--text-xs);
  line-height: 1;
  color: var(--neutral-700);
  background: var(--neutral-0);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  cursor: pointer;
  font: inherit;
  height: 18px;

  &:hover { background: var(--neutral-50); border-color: var(--neutral-300); }
  &.active { color: var(--primary-600); border-color: var(--primary-300); background: var(--primary-50); }

  &.hf-btn-compact {
    width: 18px;
    height: 18px;
    padding: 0;
    gap: 0;
    justify-content: center;
    border: none;
    background: transparent;
    color: var(--neutral-300);
    border-radius: 3px;

    &:hover { background: var(--primary-50); color: var(--primary-500); border-color: transparent; }
    &.active { color: var(--primary-500); background: var(--primary-50); border-color: transparent; }
  }
}

.hf-overlay {
  position: fixed;
  inset: 0;
  z-index: 9998;
}
.hf-dropdown {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  min-width: 130px;
  /* clamp to viewport so it never overflows the bottom edge */
  max-height: min(220px, calc(100vh - 120px));
  overflow-y: auto;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-xl);
  padding: 3px;
  z-index: 100;
  text-align: left;

  &.hf-dropdown-end { left: auto; right: 0; }
}

.hf-dropdown-fixed {
  position: fixed;
  max-height: min(220px, calc(100vh - 120px));
  overflow-y: auto;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-xl);
  padding: 3px;
  z-index: 9999;
  text-align: left;
}

.hf-search-wrap {
  position: sticky;
  top: 0;
  background: var(--neutral-0);
  z-index: 1;
  margin-bottom: 4px;
}

.hf-search {
  width: 100%;
  padding: 4px 24px 4px 8px;
  font-size: var(--text-xs);
  background: var(--neutral-50);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  outline: none;
  font: inherit;
  font-size: var(--text-xs);

  &:focus { border-color: var(--primary-400); background: var(--neutral-0); }
}
.hf-search-clear {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 16px;
  height: 16px;
  border: none;
  background: transparent;
  color: var(--neutral-500);
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 2px;

  &:hover { background: var(--neutral-100); color: var(--neutral-700); }
}

.hf-item {
  display: flex;
  align-items: center;
  width: 100%;
  padding: 4px 6px;
  border: none;
  background: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  text-align: left;
  font: inherit;
  font-size: var(--text-xs);
  color: var(--neutral-700);
  gap: var(--space-2);

  &:hover { background: var(--neutral-50); }
  &.active { background: var(--neutral-50); }
  &.selected { color: var(--primary-600); font-weight: 500; }
}
.hf-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  margin-left: auto;
  color: var(--primary-500);
  opacity: 0;
}
.hf-check.is-on { opacity: 1; }
</style>
