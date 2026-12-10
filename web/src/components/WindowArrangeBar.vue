<template>
  <!-- With two or more windows open their own overlays go clear (`.win-mode`), so this one backdrop
       takes over the dimming — the page stays dimmed the same way whether one window is open or
       several, instead of flashing as windows open and close. It also takes over the overlay's click:
       a click on it closes the top window, as a click on the backdrop of a single popup does, and
       never reaches the page underneath (IST-71). -->
  <div v-if="multiWindow" class="win-backdrop" aria-hidden="true" data-test="window-backdrop" @click.self="closeTopWindow"></div>
  <!-- Shown once two or more windows are open — agent conversations and the issue popup (IST-57).
       It stays while one window is expanded; the window list on its left brings any window to the
       front (IST-119). -->
  <div v-if="multiWindow" ref="barEl" class="win-arrange" data-test="window-arrange">
    <div ref="listEl" class="win-list" :style="listWidth != null ? { width: `${listWidth}px` } : undefined" data-test="window-list">
      <button
        v-for="(w, i) in windowList"
        :key="w.key"
        type="button"
        class="win-arrange-btn win-list-btn"
        :class="{ active: w.active, overflowed: i >= visibleCount }"
        :title="t('agent.windows.restoreHint')"
        :data-test="`window-list-${w.key}`"
        @click="restoreWindow(w.key)"
      >
        <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon(w.kind === 'issue' ? 'file-text' : 'message-circle')"></svg>
        {{ labelOf(w) }}
      </button>
    </div>
    <div v-if="overflowed.length" ref="moreEl" class="win-more">
      <button
        type="button"
        class="win-arrange-btn"
        :class="{ active: moreOpen }"
        :title="t('agent.windows.moreHint')"
        data-test="window-more"
        @click="moreOpen = !moreOpen"
      >
        +{{ overflowed.length }}
        <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('chevron-up')"></svg>
      </button>
      <div v-if="moreOpen" class="win-more-menu" role="menu">
        <button
          v-for="w in overflowed"
          :key="w.key"
          type="button"
          role="menuitem"
          class="win-more-item"
          :class="{ active: w.active }"
          @click="pickOverflowed(w.key)"
        >
          <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon(w.kind === 'issue' ? 'file-text' : 'message-circle')"></svg>
          {{ labelOf(w) }}
        </button>
      </div>
    </div>
    <template v-if="!isMobile">
    <span class="win-arrange-sep" aria-hidden="true"></span>
    <button
      v-for="m in MODES"
      :key="m.mode"
      type="button"
      class="win-arrange-btn"
      :class="{ active: tileMode === m.mode }"
      :title="tileMode === m.mode ? t('agent.windows.untileHint') : t(m.hint)"
      :data-test="`window-arrange-${m.mode}`"
      @click="toggleTiles(m.mode)"
    >
      <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon(m.icon)"></svg>
      {{ t(m.label) }}
    </button>
    <span class="win-arrange-sep" aria-hidden="true"></span>
    <button
      type="button"
      class="win-arrange-btn"
      :title="t('agent.windows.closeAllHint')"
      data-test="window-close-all"
      @click="closeAllWindows"
    >
      <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('close')"></svg>
      {{ t('agent.windows.closeAll') }}
    </button>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { actionIcon } from '@/utils/uiIcons'
import { closeAllWindows, closeTopWindow, multiWindow, restoreWindow, tileMode, toggleTiles, windowList, type TileMode } from '@/utils/dialogWindows'

const { t } = useI18n()
const route = useRoute()

// Moving to another page — another issue through 빠른 검색, say — closes every open window. Only the
// path counts: the issue list keeps its popup in the query (`?code=…&modal=1`).
watch(() => route.path, () => closeAllWindows())

const MODES: { mode: TileMode; icon: string; label: string; hint: string }[] = [
  { mode: 'grid', icon: 'layout-grid', label: 'agent.windows.tile', hint: 'agent.windows.tileHint' },
  { mode: 'columns', icon: 'layout-columns', label: 'agent.windows.columns', hint: 'agent.windows.columnsHint' },
]

// A phone shows each dialog full screen; there is nothing to arrange.
const isMobile = ref(window.innerWidth <= 768)
const onResize = () => { isMobile.value = window.innerWidth <= 768; measure() }

type WinItem = (typeof windowList.value)[number]
const labelOf = (w: WinItem) => w.label || t(w.kind === 'issue' ? 'agent.windows.issue' : 'agent.windows.chat')

// The bar may grow to 90% of the window width; window buttons past that move into the `+N`
// dropdown. Counted from the layout, so it follows the screen width and labels.
const BAR_MAX_RATIO = 0.9
// Room kept for the `+N` button (and its gap) once some buttons overflow.
const MORE_RESERVE = 72
const barEl = ref<HTMLElement | null>(null)
const listEl = ref<HTMLElement | null>(null)
const moreEl = ref<HTMLElement | null>(null)
const visibleCount = ref(Infinity)
// Clipped list width while some buttons overflow; null lets the list take its natural width.
const listWidth = ref<number | null>(null)
const moreOpen = ref(false)
const overflowed = computed(() => windowList.value.slice(visibleCount.value))

function measure(): void {
  const bar = barEl.value
  const list = listEl.value
  if (!bar || !list) return
  const btns = Array.from(list.children) as HTMLElement[]
  const ends = btns.map((b) => b.offsetLeft + b.offsetWidth)
  const contentWidth = ends[ends.length - 1] ?? 0
  // Everything on the bar except the window list and the `+N` button: other items, the 2px gaps
  // between items, and the bar's own padding and border (6px).
  const others = (Array.from(bar.children) as HTMLElement[]).filter((c) => c !== list && c !== moreEl.value)
  const rest = others.reduce((sum, c) => sum + c.offsetWidth + 2, 0) + 6
  const budget = window.innerWidth * BAR_MAX_RATIO - rest
  if (contentWidth <= budget) {
    visibleCount.value = btns.length
    listWidth.value = null
    return
  }
  const fit = ends.filter((end) => end <= budget - MORE_RESERVE).length
  visibleCount.value = fit
  listWidth.value = fit ? ends[fit - 1] ?? 0 : 0
}
const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => measure()) : null
watch(barEl, (el, old) => {
  if (old) ro?.unobserve(old)
  if (el) { ro?.observe(el); measure() }
})
watch(() => windowList.value.map((w) => w.key + w.label).join('|'), () => void nextTick(measure))
watch(overflowed, (list) => { if (!list.length) moreOpen.value = false })

function pickOverflowed(key: string): void {
  moreOpen.value = false
  restoreWindow(key)
}
function onDocPointerDown(e: PointerEvent): void {
  if (moreOpen.value && !moreEl.value?.contains(e.target as Node)) moreOpen.value = false
}

// Expanded windows leave this much room at the bottom so the bar does not cover them.
watch(multiWindow, (on) => {
  document.documentElement.style.setProperty('--win-bar-space', on ? '44px' : '0px')
}, { immediate: true })

onMounted(() => {
  window.addEventListener('resize', onResize)
  document.addEventListener('pointerdown', onDocPointerDown, true)
})
onUnmounted(() => {
  window.removeEventListener('resize', onResize)
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  ro?.disconnect()
})
</script>

<style scoped lang="scss">
.win-backdrop {
  position: fixed;
  inset: 0;
  /* Just under the popup layer (modalStack starts at 1000). */
  z-index: 999;
  background: var(--overlay-strong);
}
.win-arrange {
  position: fixed;
  left: 50%;
  bottom: var(--space-2);
  transform: translateX(-50%);
  /* Above the popup layer (modalStack, 1000+), like the agent toasts. */
  z-index: 3000;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 30px;
  max-width: calc(100vw - 2 * var(--space-3));
  padding: 2px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-full);
  background: var(--neutral-0);
  box-shadow: var(--shadow-md);
}
.win-list {
  position: relative;
  display: flex;
  flex: none;
  /* One row only: buttons past the width limit are clipped and listed in the `+N` dropdown. */
  height: 100%;
  overflow: hidden;
  gap: 2px;
}
.win-list-btn {
  flex: none;
  font-family: var(--font-mono);
  font-size: var(--text-xs);

  &.overflowed { visibility: hidden; }
}
.win-more {
  position: relative;
  flex: none;
  height: 100%;
}
.win-more-menu {
  position: absolute;
  right: 0;
  bottom: calc(100% + var(--space-2));
  display: flex;
  flex-direction: column;
  min-width: 160px;
  max-height: 50vh;
  overflow-y: auto;
  padding: var(--space-1);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  box-shadow: var(--shadow-md);
}
.win-more-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-2);
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--neutral-700);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  text-align: left;
  white-space: nowrap;
  cursor: pointer;

  &:hover { background: var(--neutral-50); color: var(--neutral-900); }
  &.active { color: var(--primary-600); }
}
.win-arrange-sep {
  width: 1px;
  height: 16px;
  margin: 0 2px;
  background: var(--neutral-200);
}
.win-arrange-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  height: 100%;
  padding: 0 var(--space-3);
  border: 1px solid transparent;
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--neutral-700);
  font-size: var(--text-sm);
  white-space: nowrap;
  cursor: pointer;

  &:hover { background: var(--neutral-50); color: var(--neutral-900); }
  &.active { border-color: var(--primary-300); background: var(--primary-50); color: var(--primary-600); }
}
</style>
