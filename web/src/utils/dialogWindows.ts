// Floating dialog windows — the agent conversations and the issue popup (IST-57).
//
// Each conversation gets its own window, so several can be open with the issue popup among them.
// This registry knows which boxes those are, so that:
//   - with two or more open, their overlays stop acting as backdrops (`multiWindow`) — a backdrop
//     over the whole screen would make every window under the top one unreachable;
//   - they can be laid out — a full grid or side-by-side columns (`tileWindows`) — and put back
//     where they were (`untileWindows`).
//
// Stacking order stays with `modalStack`; this only deals with geometry.
import { computed, nextTick, reactive, ref } from 'vue'

export interface WindowHooks {
  /** The window's own close — the same path as its close button, so unsaved-change checks still run. */
  close?: () => void
  /** What its button in the window list says — the issue code, or 빠른 대화. */
  label?: () => string
  /** `chat` for a conversation, `issue` for the issue popup — picks the button's icon. */
  kind?: 'chat' | 'issue'
  /** Leaves expanded mode. */
  collapse?: () => void
  /** Enters expanded mode — a window picked from the list while another is expanded opens expanded. */
  expand?: () => void
  /** Brings it to the front of the modal stack. */
  raise?: () => void
  /** Whether it is drawn on top of the others — highlights its button in the window list. */
  isTop?: () => boolean
}

interface DialogWindow extends WindowHooks {
  /** The box that moves — the element `v-drag-handle` drags. */
  el: () => HTMLElement | null
}

const windows = reactive(new Map<string, DialogWindow>())
/** Inline style of each box before it was tiled, so untiling restores it exactly. */
const saved = new Map<HTMLElement, string>()

export const windowCount = computed(() => windows.size)
export const multiWindow = computed(() => windows.size >= 2)
/** `grid` fills rows and columns; `columns` puts every window side by side at full height. */
export type TileMode = 'grid' | 'columns'
export const tileMode = ref<TileMode | null>(null)
export const tiled = computed(() => tileMode.value !== null)

/** Gap between tiles and around the screen edge. */
const GAP = 8
/** Kept free at the bottom of the screen for the arrange button (`WindowArrangeBar.vue`). */
const BAR_PX = 44
/** How far each new window is shifted from the one before, so they do not open exactly on top. */
const CASCADE_PX = 28

let keySeq = 0
/** A key for a window being created — one per component instance. */
export function nextWindowKey(prefix: string): string {
  return `${prefix}:${++keySeq}`
}

/**
 * The window that is expanded to cover the screen, if any. While one is, every other window is
 * hidden and reached through the window list in the bottom bar (`WindowArrangeBar.vue`).
 */
export const expandedKey = ref<string | null>(null)

/** Every open window, in the order they were opened — the window list in the bottom bar. */
export const windowList = computed(() => {
  const ex = expandedKey.value
  return Array.from(windows.entries()).map(([key, w]) => ({
    key,
    label: w.label?.() ?? '',
    kind: w.kind ?? 'chat',
    active: ex ? key === ex : !!w.isTop?.(),
  }))
})

export function isWindowMinimized(key: string): boolean {
  return expandedKey.value !== null && expandedKey.value !== key && windows.has(key)
}

export function registerWindow(key: string, el: () => HTMLElement | null, hooks: WindowHooks = {}): void {
  // A window opened while another covers the screen would land behind it — bring the rest back.
  const ex = expandedKey.value
  if (ex) {
    expandedKey.value = null
    windows.get(ex)?.collapse?.()
  }
  windows.set(key, { el, ...hooks })
  if (tiled.value) void nextTick(applyTiles)
}

/** A window reports entering or leaving expanded mode. */
export function setWindowExpanded(key: string, on: boolean): void {
  const w = windows.get(key)
  if (!w) return
  if (on) {
    const prev = expandedKey.value
    expandedKey.value = key
    if (prev && prev !== key) windows.get(prev)?.collapse?.()
    // Tile geometry is inline `!important`, which beats the `.expanded` rules — the box would stay a
    // tile-sized box drifting to the middle. Give it its own styles back while it is expanded.
    const box = w.el()
    if (box && saved.has(box)) {
      box.style.cssText = saved.get(box)!
      saved.delete(box)
    }
  } else if (expandedKey.value === key) {
    expandedKey.value = null
    if (tiled.value) void nextTick(applyTiles)
  }
}

/**
 * Window list click: bring that window to the front. While another window is expanded, the picked
 * one takes over expanded mode — switching windows keeps the screen covered.
 */
export function restoreWindow(key: string): void {
  const ex = expandedKey.value
  const w = windows.get(key)
  if (ex && ex !== key) {
    // Collapse first so the picked window's expand is the last word (both agent dialogs remember it).
    expandedKey.value = null
    windows.get(ex)?.collapse?.()
    if (w?.expand) w.expand()
    else if (tiled.value) void nextTick(applyTiles)
  }
  w?.raise?.()
}

export function unregisterWindow(key: string): void {
  const w = windows.get(key)
  if (!w) return
  const box = w.el()
  if (box) saved.delete(box)
  windows.delete(key)
  if (expandedKey.value === key) expandedKey.value = null
  if (!tiled.value) return
  // One window left is not an arrangement — give it back its own place.
  if (windows.size < 2) untileWindows()
  else void nextTick(applyTiles)
}

/** How many windows are open besides `key` — the cascade step for a window being opened. */
export function cascadeIndex(key: string): number {
  let n = 0
  for (const k of windows.keys()) if (k !== key) n++
  return n
}

export function cascadeOffset(key: string): number {
  return (cascadeIndex(key) % 8) * CASCADE_PX
}

function setImportant(box: HTMLElement, props: Record<string, string>): void {
  // `important`, because the expanded and mobile layouts pin these with `!important` in CSS.
  for (const [k, v] of Object.entries(props)) box.style.setProperty(k, v, 'important')
}

function applyTiles(): void {
  // The expanded window keeps its own full-screen styles.
  const boxes = Array.from(windows.entries())
    .filter(([k]) => k !== expandedKey.value)
    .map(([, w]) => w.el())
    .filter((b): b is HTMLElement => !!b)
  const n = boxes.length
  if (n === 0) return
  const cols = tileMode.value === 'columns' ? n : Math.ceil(Math.sqrt(n))
  const rows = Math.ceil(n / cols)
  const cellW = Math.floor((window.innerWidth - GAP * (cols + 1)) / cols)
  const cellH = Math.floor((window.innerHeight - BAR_PX - GAP * (rows + 1)) / rows)
  boxes.forEach((box, i) => {
    if (!saved.has(box)) saved.set(box, box.style.cssText)
    const col = i % cols
    const row = Math.floor(i / cols)
    setImportant(box, {
      position: 'fixed',
      margin: '0',
      transform: 'none',
      left: `${GAP + col * (cellW + GAP)}px`,
      top: `${GAP + row * (cellH + GAP)}px`,
      width: `${cellW}px`,
      height: `${cellH}px`,
      'max-width': 'none',
      'max-height': 'none',
      'min-width': '0',
    })
  })
}

// Tile sizes are pixels worked out from the window size, so a resize has to work them out again —
// otherwise the grid keeps the old window's cells and runs off (or leaves a gap at) the edge (IST-106).
// The expanded window is sized in viewport units by its own CSS and follows on its own.
if (typeof window !== 'undefined') {
  window.addEventListener('resize', () => {
    if (tiled.value) applyTiles()
  })
}

export function tileWindows(mode: TileMode = 'grid'): void {
  if (windows.size < 2) return
  tileMode.value = mode
  applyTiles()
}

export function untileWindows(): void {
  tileMode.value = null
  for (const [box, css] of saved) box.style.cssText = css
  saved.clear()
}

/** Closes every window (the window bar's 전체 닫기). Copied first: each close unregisters itself. */
export function closeAllWindows(): void {
  for (const w of Array.from(windows.values())) w.close?.()
}

/**
 * A click on the shared backdrop (`WindowArrangeBar.vue`): closes the window drawn on top, through
 * its own close so unsaved-change checks still run — what a backdrop click does with one popup open.
 * The expanded window covers the others, so it counts as the top one.
 */
export function closeTopWindow(): void {
  const ex = expandedKey.value
  let top = ex ? windows.get(ex) : undefined
  if (!top) {
    let topZ = -Infinity
    for (const w of windows.values()) {
      const overlay = w.el()?.closest<HTMLElement>('.modal-overlay')
      const z = overlay ? Number(getComputedStyle(overlay).zIndex) : NaN
      if (!Number.isNaN(z) && z >= topZ) { topZ = z; top = w }
    }
  }
  top?.close?.()
}

/** Pressing the active arrangement again puts the windows back; the other one switches to it. */
export function toggleTiles(mode: TileMode = 'grid'): void {
  if (tileMode.value === mode) untileWindows()
  else tileWindows(mode)
}
