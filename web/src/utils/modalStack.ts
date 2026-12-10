// Global modal stack — the order popups were opened in, top last.
// Each modal obtains a token via pushModal() when opened and calls popModal(token) when closed.
// - ESC: guard the handler with isTopModal(token) so only the top one closes.
// - Stacking: bind modalZIndex(token) as the overlay's z-index, so the popup opened last is drawn on
//   top wherever it sits in the DOM (IST-8). A fixed z-index per component cannot do that — equal
//   values fall back to DOM order, which is template order, not the order things were opened in.
import { reactive } from 'vue'

// Reactive so a z-index bound in a template follows pushes, pops and raises.
const stack = reactive<number[]>([])
let nextId = 0

/** Where the popup layer starts; each popup above takes the next step. Things that must stay above
 *  every popup — dropdown menus, toasts, the progress bar — use fixed values well past this range. */
export const MODAL_Z_BASE = 1000
/** Room between two popups for a component's own inner layers (a card above its backdrop, say). */
const MODAL_Z_STEP = 10

export function pushModal(): number {
  const id = ++nextId
  stack.push(id)
  return id
}

export function popModal(id: number) {
  const i = stack.lastIndexOf(id)
  if (i >= 0) stack.splice(i, 1)
}

export function isTopModal(id: number): boolean {
  return stack.length > 0 && stack[stack.length - 1] === id
}

/** The z-index for this popup's overlay, or undefined when it is not open (the CSS value applies). */
export function modalZIndex(id: number): number | undefined {
  const i = stack.indexOf(id)
  return i < 0 ? undefined : MODAL_Z_BASE + (i + 1) * MODAL_Z_STEP
}

/** Moves an open popup to the top — for windows that can be clicked while another is above them. */
export function raiseModal(id: number) {
  const i = stack.indexOf(id)
  if (i < 0 || i === stack.length - 1) return
  stack.splice(i, 1)
  stack.push(id)
}

/**
 * `@mousedown` on an overlay that can sit under another one: brings it forward — unless the press
 * landed in a popup rendered inside it (a non-teleported BaseModal, say). That popup is already
 * above it, and raising the parent would make ESC close the parent first.
 *
 * Bind it to `@pointerdown`, not `@mousedown`: the title-bar drag (`v-drag-handle`) cancels the
 * pointer press, and a cancelled `pointerdown` never produces a `mousedown` — clicking a window's
 * title bar left it behind the others (IST-57).
 */
export function raiseOnPress(id: number, e: MouseEvent) {
  const own = e.currentTarget as Element | null
  const hit = (e.target as Element | null)?.closest?.('.modal-overlay')
  if (own && hit && hit !== own) return
  raiseModal(id)
}

// Whether any modal is open on the stack. Used to guard always-visible panels that don't participate in
// modalStack (the issue side panel, say) so they yield ESC when a modal such as the lightbox sits above them.
export function hasOpenModal(): boolean {
  return stack.length > 0
}
