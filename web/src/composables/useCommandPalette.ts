// Global command palette open state and its two entry keys.
// App.vue owns the single <CommandPalette /> mount and registers the hotkeys once.
//
//   ⌘K  빠른 검색   — always opens on search
//   ⌘I  빠른 대화   — always opens on the agent conversation
//
// Both are toggles: pressing the key for the mode you are already in closes it. The palette makes
// that call (it knows when search is laid over a conversation, where closing means going back).
import { ref } from 'vue'

export type PaletteMode = 'search' | 'agent'

const open = ref(false)

// The palette is behind v-if, so it is unmounted when a hotkey fires from the closed state and an
// event would land on nobody. The request is state instead: it survives until the palette mounts,
// reads it and clears it. The seq is what makes a repeat of the same mode a fresh request.
// `fresh`: the press opened the palette, so it shows that mode rather than toggling it off.
const request = ref<{ mode: PaletteMode; seq: number; fresh: boolean } | null>(null)
let seq = 0

// What was typed into the search box and the quick chat composer. Both components unmount on
// close, so the text lives here to be found again on the next open (IST-101).
const query = ref('')
const chatDraft = ref('')

export function usePaletteQuery() {
  return query
}

export function usePaletteChatDraft() {
  return chatDraft
}

export function usePaletteOpen() {
  return open
}

/** The palette reads this on mount and on change, applies it, then clears it. */
export function usePaletteRequest() {
  return request
}

/** Mode-neutral open — reopening whatever was there (the agent-completion toast uses this). */
export function openPalette() {
  open.value = true
}

export function closePalette() {
  open.value = false
}

function openIn(m: PaletteMode) {
  request.value = { mode: m, seq: ++seq, fresh: !open.value }
  open.value = true
}

export function openPaletteInSearchMode() {
  openIn('search')
}

export function openPaletteInAgentMode() {
  openIn('agent')
}

// e.code is checked alongside e.key because a non-latin IME layout (ko/ja) reports a composed
// character in e.key while the physical key stays KeyK / KeyI.
function onKeydown(e: KeyboardEvent) {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return
  if (e.code === 'KeyK' || e.key.toLowerCase() === 'k') {
    e.preventDefault()
    openPaletteInSearchMode()
    return
  }
  if (e.code === 'KeyI' || e.key.toLowerCase() === 'i') {
    e.preventDefault()
    openPaletteInAgentMode()
  }
}

export function registerPaletteHotkey() {
  window.addEventListener('keydown', onKeydown)
}

export function unregisterPaletteHotkey() {
  window.removeEventListener('keydown', onKeydown)
}

function isMac(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
}

/** Trigger label hint — ⌘K on mac, Ctrl K elsewhere. */
export function paletteHotkeyLabel(): string {
  return isMac() ? '⌘K' : 'Ctrl K'
}

/** Same, for the agent conversation. */
export function agentHotkeyLabel(): string {
  return isMac() ? '⌘I' : 'Ctrl I'
}
