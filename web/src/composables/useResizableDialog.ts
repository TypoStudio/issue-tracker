// Making the browser's own resize grip behave, and remembering where the user put the box
// (RLY-5-58, RLY-5-59).
//
// `resize: both` grows an element's box. The dialogs that use it sit in `.modal-overlay`, which is
// `flex items-center justify-center` — so every frame of a drag the overlay *re-centres* what the
// drag just grew. Widen by 20px and the left edge moves 10px left, which leaves the bottom-right
// corner only 10px further right than it was: the grip advances at **half** the speed of the
// pointer. The pointer runs away from the corner it is supposedly holding, ends up over the
// backdrop, and the release closes the dialog.
//
// The fix is to stop the centring from fighting the drag: the moment the grip is pressed, the box
// is pinned where it already is (`position: fixed` at its current rect), so growth can only move
// the bottom-right corner. Centring still decides where the dialog *opens*; it just stops having an
// opinion while the user is dragging.
//
// There is no `resizestart` event to hang this on, so the grip is recognised by where the pointer
// went down — the corner square the browser draws it in.

import { onBeforeUnmount, onMounted, type Ref } from 'vue'

/** How far from the bottom-right corner still counts as the grip. The glyph is ~16px. */
const GRIP_PX = 22

/** Keep at least this much of the box on screen when a remembered position is restored. */
const KEEP_VISIBLE_PX = 80

interface Placement {
  left: number
  top: number
  width: number
  height: number
}

function read(key: string): Placement | null {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Placement>
    const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
    if (!ok(parsed.left) || !ok(parsed.top) || !ok(parsed.width) || !ok(parsed.height)) return null
    return parsed as Placement
  } catch {
    return null
  }
}

function write(key: string, placement: Placement): void {
  try {
    localStorage.setItem(key, JSON.stringify(placement))
  } catch {
    // Storage full or blocked. The dialog still works; it just opens where it always did.
  }
}

/**
 * Pulls a remembered box back onto the screen.
 *
 * The display it was put on may be gone, or smaller. A dialog restored onto a monitor that is no
 * longer there is a dialog the user cannot reach, so the size is capped to the viewport and the
 * position is kept far enough inside that the title bar can still be grabbed.
 */
function clamp(placement: Placement): Placement {
  const width = Math.min(placement.width, window.innerWidth)
  const height = Math.min(placement.height, window.innerHeight)
  return {
    width,
    height,
    left: Math.min(Math.max(placement.left, 0), Math.max(window.innerWidth - KEEP_VISIBLE_PX, 0)),
    top: Math.min(Math.max(placement.top, 0), Math.max(window.innerHeight - KEEP_VISIBLE_PX, 0)),
  }
}

export function useResizableDialog(
  el: Ref<HTMLElement | null>,
  storageKey?: string,
  /** Shift from the remembered place, so a window opened beside others does not land on them (IST-57). */
  offset?: () => number,
) {
  /**
   * True from the moment the grip is pressed until just after it is released.
   *
   * Read by the overlay's close handler: a drag that happens to end over the backdrop is not a
   * click on the backdrop, and closing on it throws away the conversation the user was resizing.
   */
  let dragging = false
  /**
   * The press started on this box. Several of these dialogs can be open at once (IST-57) and the
   * release listener is on the window, so without this every one of them would store its own box
   * on any click — the last one to run, not the one the user moved, would win.
   */
  let pressed = false

  /**
   * Fixes the box at the place it currently *appears*, and takes the centring and the header
   * drag's transform out of the picture.
   *
   * The transform matters (RLY-5-59). `v-drag-handle` moves the dialog with
   * `transform: translate(…)` while its layout box stays centred, and `getBoundingClientRect()`
   * already includes that offset — so pinning `left`/`top` to the visual rect while *leaving* the
   * transform applied moved the box by the drag distance a second time. A dialog dragged to the
   * corner jumped away the instant its grip was touched. Folding the transform into `left`/`top`
   * and clearing it keeps the box exactly where it looks like it is; the directive reads the
   * transform back as `0,0` and carries on from there.
   */
  function pin(target: HTMLElement): void {
    const rect = target.getBoundingClientRect()
    target.style.position = 'fixed'
    target.style.margin = '0'
    target.style.transform = 'none'
    target.style.left = `${Math.round(rect.left)}px`
    target.style.top = `${Math.round(rect.top)}px`
  }

  function isGrip(target: HTMLElement, event: PointerEvent): boolean {
    // Only when the browser is actually drawing one. `.expanded` sets `resize: none`.
    if (getComputedStyle(target).resize === 'none') return false
    const rect = target.getBoundingClientRect()
    return rect.right - event.clientX <= GRIP_PX && rect.bottom - event.clientY <= GRIP_PX
  }

  function onPointerDown(event: PointerEvent) {
    const target = el.value
    if (!target || event.button !== 0) return
    pressed = true
    if (isGrip(target, event)) {
      dragging = true
      pin(target)
      return
    }
    // A header drag is about to start: pin first, for the same reason. Without it the first grip
    // press after a move is the one that jumps.
    if ((event.target as HTMLElement | null)?.closest?.('[data-drag-handle]')) {
      pin(target)
    }
  }

  /** Stores where the user left it, so the next open starts there (RLY-5-59). */
  function remember() {
    const target = el.value
    if (!storageKey || !target) return
    // Not while expanded (`resize: none`): a full-screen box is not a place the user put it, and
    // remembering it reopened the dialog at full size with no way back but dragging it small.
    if (getComputedStyle(target).resize === 'none') return
    // Nor a grid cell (`dialogWindows` lays tiles out with `!important`) — the arrangement put it there.
    if (target.style.getPropertyPriority('width') === 'important') return
    const rect = target.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) return
    write(storageKey, {
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    })
  }

  function onPointerUp() {
    if (pressed) remember()
    pressed = false
    if (!dragging) return
    // Cleared after the click that follows this release has been and gone, so the overlay's
    // handler can still see that a drag was in progress.
    setTimeout(() => {
      dragging = false
    }, 0)
  }

  function restore() {
    const target = el.value
    if (!storageKey || !target) return
    const shift = offset?.() ?? 0
    const stored = read(storageKey)
    if (!stored) {
      // Still centred by the overlay; the drag handle reads this back as its starting offset.
      if (shift) target.style.transform = `translate(${shift}px, ${shift}px)`
      return
    }
    const placement = clamp({ ...stored, left: stored.left + shift, top: stored.top + shift })
    target.style.position = 'fixed'
    target.style.margin = '0'
    target.style.transform = 'none'
    target.style.left = `${placement.left}px`
    target.style.top = `${placement.top}px`
    target.style.width = `${placement.width}px`
    target.style.height = `${placement.height}px`
  }

  onMounted(() => {
    restore()
    // Capture phase, so the box is pinned before `v-drag-handle` (on the header, inside the box)
    // reads its starting transform. Bubbling ran the header first: it read the cascade offset or an
    // earlier drag's translate, `pin` then folded that same offset into left/top, and the first move
    // applied it a second time — the window jumped away from the pointer as the drag began (IST-57).
    el.value?.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('pointerup', onPointerUp)
  })

  onBeforeUnmount(() => {
    el.value?.removeEventListener('pointerdown', onPointerDown, true)
    window.removeEventListener('pointerup', onPointerUp)
  })

  return {
    /** Whether a resize drag is in flight — the overlay asks before it closes on a backdrop click. */
    isResizing: () => dragging,
    /** Forgets the remembered box, so the dialog opens centred again. */
    resetPlacement: () => {
      if (storageKey) localStorage.removeItem(storageKey)
    },
  }
}
