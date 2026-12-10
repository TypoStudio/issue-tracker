// Resizing a popup from any edge, not only the bottom-right corner (IST-106).
//
// The popups that can be resized say so with `resize: both`, and the browser only draws (and only
// honours) that grip at the bottom-right. This adds the other three edges and corners for every such
// box, with no per-dialog wiring: a press within `EDGE_PX` of an edge resizes the box from that edge.
// The bottom-right grip is left to the browser, so its mark and behaviour stay as they were.
//
// A box is found by walking up from the pointer to the first element with `resize: both`. Expanded
// popups set `resize: none` and arranged (tiled) ones carry inline `!important` sizes — both are left
// alone, the same rules `useResizableDialog` follows.

/** Width of the band inside each edge that grabs it. */
const EDGE_PX = 6
/** Corners grab a little further in, so a diagonal is easy to hit. */
const CORNER_PX = 14
/** The browser's own grip square at the bottom-right — `useResizableDialog` uses the same size. */
const GRIP_PX = 22

interface Edges {
  n: boolean
  s: boolean
  w: boolean
  e: boolean
}

const CURSORS: Record<string, string> = {
  n: 'ns-resize',
  s: 'ns-resize',
  w: 'ew-resize',
  e: 'ew-resize',
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
}

function resizableBox(target: EventTarget | null): HTMLElement | null {
  let el = target instanceof Element ? (target as HTMLElement) : null
  while (el && el !== document.body) {
    // Form fields have their own grips (a textarea's is `resize: both` in some browsers).
    if (el.tagName !== 'TEXTAREA' && el.tagName !== 'INPUT') {
      const resize = getComputedStyle(el).resize
      if (resize === 'both') {
        if (el.style.getPropertyPriority('width') === 'important') return null
        return el
      }
    }
    el = el.parentElement
  }
  return null
}

function edgesAt(box: HTMLElement, x: number, y: number): Edges | null {
  const r = box.getBoundingClientRect()
  if (x < r.left || x > r.right || y < r.top || y > r.bottom) return null
  // The browser's grip — not ours.
  if (r.right - x <= GRIP_PX && r.bottom - y <= GRIP_PX) return null
  const nearW = x - r.left <= CORNER_PX
  const nearE = r.right - x <= CORNER_PX
  const nearN = y - r.top <= CORNER_PX
  const nearS = r.bottom - y <= CORNER_PX
  const e: Edges = {
    w: x - r.left <= EDGE_PX || (nearW && (nearN || nearS)),
    e: r.right - x <= EDGE_PX || (nearE && (nearN || nearS)),
    n: y - r.top <= EDGE_PX || (nearN && (nearW || nearE)),
    s: r.bottom - y <= EDGE_PX || (nearS && (nearW || nearE)),
  }
  return e.n || e.s || e.w || e.e ? e : null
}

function cursorFor(e: Edges): string {
  return CURSORS[`${e.n ? 'n' : e.s ? 's' : ''}${e.w ? 'w' : e.e ? 'e' : ''}`] ?? 'default'
}

function px(value: string, fallback: number): number {
  const n = parseFloat(value)
  return Number.isFinite(n) ? n : fallback
}

function setCursor(cursor: string | null): void {
  const root = document.documentElement
  if (cursor) root.dataset.edgeResize = cursor
  else delete root.dataset.edgeResize
}

let resizing = false
/**
 * Presses taken as an edge resize. The header drag (`v-drag-handle`) checks this and stands aside;
 * the event still travels on, so `useResizableDialog` sees the press and remembers the new size.
 */
const edgePresses = new WeakSet<Event>()
export function isEdgeResizePress(ev: Event): boolean {
  return edgePresses.has(ev)
}

function onPointerMove(ev: PointerEvent): void {
  if (resizing || ev.buttons) return
  const box = resizableBox(ev.target)
  const edges = box ? edgesAt(box, ev.clientX, ev.clientY) : null
  setCursor(edges ? cursorFor(edges) : null)
}

function onPointerDown(ev: PointerEvent): void {
  if (ev.button !== 0) return
  const box = resizableBox(ev.target)
  if (!box) return
  const edges = edgesAt(box, ev.clientX, ev.clientY)
  if (!edges) return
  ev.preventDefault()
  edgePresses.add(ev)

  const r = box.getBoundingClientRect()
  const cs = getComputedStyle(box)
  const minW = px(cs.minWidth, 0)
  const minH = px(cs.minHeight, 0)
  const maxW = px(cs.maxWidth, Infinity)
  const maxH = px(cs.maxHeight, Infinity)
  // Pinned where it already is, so the overlay's centring cannot move the edge being held
  // (see `useResizableDialog` — the same fault, from the other corner).
  box.style.position = 'fixed'
  box.style.margin = '0'
  box.style.transform = 'none'
  box.style.left = `${r.left}px`
  box.style.top = `${r.top}px`
  box.style.width = `${r.width}px`
  box.style.height = `${r.height}px`

  resizing = true
  const startX = ev.clientX
  const startY = ev.clientY
  const clampW = (w: number) => Math.min(Math.max(w, minW), maxW)
  const clampH = (h: number) => Math.min(Math.max(h, minH), maxH)

  const onMove = (m: PointerEvent) => {
    // The pointer is kept inside the window, so an edge cannot be dragged off screen.
    const x = Math.min(Math.max(m.clientX, 0), window.innerWidth)
    const y = Math.min(Math.max(m.clientY, 0), window.innerHeight)
    const dx = x - startX
    const dy = y - startY
    if (edges.e) box.style.width = `${clampW(r.width + dx)}px`
    if (edges.s) box.style.height = `${clampH(r.height + dy)}px`
    if (edges.w) {
      const w = clampW(r.width - dx)
      box.style.width = `${w}px`
      box.style.left = `${r.right - w}px`
    }
    if (edges.n) {
      const h = clampH(r.height - dy)
      box.style.height = `${h}px`
      box.style.top = `${r.bottom - h}px`
    }
  }
  const onUp = () => {
    window.removeEventListener('pointermove', onMove, true)
    window.removeEventListener('pointerup', onUp, true)
    resizing = false
    setCursor(null)
    // A release over the backdrop is not a click on it — swallow the click that follows, or the
    // popup the user was resizing closes.
    const swallow = (c: MouseEvent) => {
      c.stopPropagation()
      c.preventDefault()
    }
    window.addEventListener('click', swallow, true)
    setTimeout(() => window.removeEventListener('click', swallow, true), 0)
  }
  window.addEventListener('pointermove', onMove, true)
  window.addEventListener('pointerup', onUp, true)
}

/** Installs the edge resize once for the whole app (`main.ts`). */
export function installEdgeResize(): void {
  window.addEventListener('pointermove', onPointerMove, { passive: true })
  window.addEventListener('pointerdown', onPointerDown, true)
}
