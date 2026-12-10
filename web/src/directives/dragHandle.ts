import type { Directive } from 'vue'
import { isEdgeResizePress } from '@/utils/edgeResize'

// Interactive child elements that must not start a drag (the close button, a code input, …).
const IGNORE_SELECTOR = 'button, input, select, textarea, a, [contenteditable="true"]'

function readTranslate(box: HTMLElement): { x: number; y: number } {
  const t = getComputedStyle(box).transform
  if (!t || t === 'none') return { x: 0, y: 0 }
  const m = new DOMMatrixReadOnly(t)
  return { x: m.m41, y: m.m42 }
}

/**
 * The box this handle moves (RLY-5-78).
 *
 * `[data-drag-box]` when the dialog says which element it is, and the handle's parent otherwise —
 * which is what every caller relied on until one of them wrapped its header in a layout div. The
 * handle then moved **the wrapper**: the title bar slid across the dialog and the conversation
 * under it stayed put. A parent is a fact about the markup, and markup is exactly the thing that
 * gets a wrapper added to it.
 */
function boxOf(handle: HTMLElement): HTMLElement | null {
  return handle.closest<HTMLElement>('[data-drag-box]') ?? handle.parentElement
}

function onPointerDown(e: PointerEvent) {
  if (e.button !== 0) return
  // A press on the box's edge resizes it (IST-106) — even where the edge runs along the title bar.
  if (isEdgeResizePress(e)) return
  if ((e.target as HTMLElement).closest(IGNORE_SELECTOR)) return
  const handle = e.currentTarget as HTMLElement
  const box = boxOf(handle)
  if (!box) return

  e.preventDefault()
  const startX = e.clientX
  const startY = e.clientY
  const base = readTranslate(box)
  handle.style.cursor = 'grabbing'
  handle.setPointerCapture(e.pointerId)

  const onMove = (ev: PointerEvent) => {
    box.style.transform = `translate(${base.x + ev.clientX - startX}px, ${base.y + ev.clientY - startY}px)`
  }
  const onUp = (ev: PointerEvent) => {
    handle.style.cursor = 'grab'
    handle.releasePointerCapture(ev.pointerId)
    handle.removeEventListener('pointermove', onMove)
    handle.removeEventListener('pointerup', onUp)
  }
  handle.addEventListener('pointermove', onMove)
  handle.addEventListener('pointerup', onUp)
}

/**
 * Handles currently bound. A handle is detached while its dialog is expanded (`v-drag-handle="!expanded"`),
 * so this holds exactly the boxes that are free-floating — the ones to pull back on a window resize (IST-106).
 */
const handles = new Set<HTMLElement>()
/**
 * The translate the user left a box at (`origin`), before any resize nudged it, and the translate the
 * last resize set (`applied`). Each resize starts from `origin`, so growing the window again puts the
 * box back where the user had it instead of where the small window pushed it. When the box no longer
 * shows `applied`, something else moved it — a header drag, or `useResizableDialog` folding the
 * transform into left/top — and where it is now becomes the new origin.
 */
const fitted = new WeakMap<HTMLElement, { origin: { x: number; y: number }; applied: { x: number; y: number } }>()

/**
 * Moves a box back inside the window. When it is larger than the window the top-left corner wins —
 * the title bar (and the close button) stay reachable, the overflow goes off the bottom/right.
 */
function fitBox(box: HTMLElement): void {
  // Laid out by the window arrangement (`dialogWindows`, inline `!important`) — it re-fits on its own.
  if (box.style.getPropertyPriority('width') === 'important') return
  const now = readTranslate(box)
  const prev = fitted.get(box)
  const origin = prev && Math.abs(prev.applied.x - now.x) < 0.5 && Math.abs(prev.applied.y - now.y) < 0.5 ? prev.origin : now
  box.style.transform = `translate(${origin.x}px, ${origin.y}px)`
  fitted.set(box, { origin, applied: origin })
  const r = box.getBoundingClientRect()
  if (r.width < 1 || r.height < 1) return
  let dx = 0
  let dy = 0
  if (r.right > window.innerWidth) dx = window.innerWidth - r.right
  if (r.left + dx < 0) dx = -r.left
  if (r.bottom > window.innerHeight) dy = window.innerHeight - r.bottom
  if (r.top + dy < 0) dy = -r.top
  if (!dx && !dy) return
  const applied = { x: origin.x + dx, y: origin.y + dy }
  box.style.transform = `translate(${applied.x}px, ${applied.y}px)`
  fitted.set(box, { origin, applied })
}

let frame = 0
function onWindowResize(): void {
  if (frame) return
  frame = requestAnimationFrame(() => {
    frame = 0
    const boxes = new Set<HTMLElement>()
    for (const h of handles) {
      const box = boxOf(h)
      if (box) boxes.add(box)
    }
    boxes.forEach(fitBox)
  })
}

function attach(el: HTMLElement) {
  if ((el as any).__dragHandleBound) return
  ;(el as any).__dragHandleBound = true
  if (handles.size === 0) window.addEventListener('resize', onWindowResize)
  handles.add(el)
  el.style.cursor = 'grab'
  // Says what this is, for anything that needs to know a drag is about to start without guessing
  // class names — `useResizableDialog` pins the box on it (RLY-5-59).
  el.setAttribute('data-drag-handle', '')
  el.addEventListener('pointerdown', onPointerDown)
}
function detach(el: HTMLElement) {
  if (!(el as any).__dragHandleBound) return
  ;(el as any).__dragHandleBound = false
  handles.delete(el)
  if (handles.size === 0) window.removeEventListener('resize', onWindowResize)
  el.style.cursor = ''
  el.removeAttribute('data-drag-handle')
  el.removeEventListener('pointerdown', onPointerDown)
}

// Attached to a title bar, it makes the dialog draggable — the nearest `[data-drag-box]` ancestor,
// or the immediate parent when the dialog does not mark one.
// Passing false (v-drag-handle="!pageMode", say) disables it. The position isn't stored and resets on reopen, since the DOM is recreated.
export const vDragHandle: Directive<HTMLElement, boolean | void> = {
  mounted(el, binding) {
    if (binding.value === false) return
    attach(el)
  },
  updated(el, binding) {
    if (binding.value === false) detach(el)
    else attach(el)
  },
  unmounted: detach,
}
