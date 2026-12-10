import type { Directive } from 'vue'

type DropHandler = ((files: File[]) => void) | null | undefined | false

interface DropState {
  handler: DropHandler
  depth: number
  enter: (e: DragEvent) => void
  over: (e: DragEvent) => void
  leave: (e: DragEvent) => void
  drop: (e: DragEvent) => void
}

const ACTIVE_CLASS = 'is-file-dragover'
const states = new WeakMap<HTMLElement, DropState>()

// Only react to OS file drags — text selections and in-app row drags pass through untouched.
const carriesFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')

/**
 * `v-file-drop="files => …"` — dropping files on the element hands them to the callback and marks
 * the element with `.is-file-dragover` while a file is held over it. A falsy value disables the
 * zone (read-only views); the drop is then left to the browser.
 */
export const vFileDrop: Directive<HTMLElement, DropHandler> = {
  mounted(el, binding) {
    const s: DropState = {
      handler: binding.value,
      depth: 0,
      // Child elements fire their own enter/leave pairs; count them so the highlight doesn't flicker.
      enter(e) {
        if (!s.handler || !carriesFiles(e)) return
        e.preventDefault()
        s.depth++
        el.classList.add(ACTIVE_CLASS)
      },
      over(e) {
        if (!s.handler || !carriesFiles(e)) return
        e.preventDefault()
        e.dataTransfer!.dropEffect = 'copy'
      },
      leave(e) {
        if (!s.handler || !carriesFiles(e)) return
        s.depth = Math.max(0, s.depth - 1)
        if (!s.depth) el.classList.remove(ACTIVE_CLASS)
      },
      drop(e) {
        if (!s.handler || !carriesFiles(e)) return
        e.preventDefault()
        // Nested zones (an edit form inside a comment list zone) — the innermost one wins.
        e.stopPropagation()
        s.depth = 0
        el.classList.remove(ACTIVE_CLASS)
        const files = Array.from(e.dataTransfer?.files || [])
        if (files.length) s.handler(files)
      },
    }
    states.set(el, s)
    el.addEventListener('dragenter', s.enter)
    el.addEventListener('dragover', s.over)
    el.addEventListener('dragleave', s.leave)
    el.addEventListener('drop', s.drop)
  },
  updated(el, binding) {
    const s = states.get(el)
    if (!s) return
    s.handler = binding.value
    if (!s.handler) {
      s.depth = 0
      el.classList.remove(ACTIVE_CLASS)
    }
  },
  unmounted(el) {
    const s = states.get(el)
    if (!s) return
    el.removeEventListener('dragenter', s.enter)
    el.removeEventListener('dragover', s.over)
    el.removeEventListener('dragleave', s.leave)
    el.removeEventListener('drop', s.drop)
    states.delete(el)
  },
}
