// One floating menu on screen at a time.
//
// A real module, not a variable in a component: `<script setup>` runs per instance, so a `let`
// declared there is per-instance and every picker ends up with its own registry — which is exactly
// how three menus stayed open at once.
//
// Needed because these menus teleport to the body: clicking another picker's trigger does not
// reach the first menu's outside-click handler, so nothing closes it.

let current: (() => void) | null = null

/** Closes whatever was open and records this one as the open menu. */
export function claimOpenMenu(close: () => void) {
  if (current && current !== close) current()
  current = close
}

/** Drops the record if it is still this menu. Call on close and on unmount. */
export function releaseOpenMenu(close: () => void) {
  if (current === close) current = null
}
