// One floating window — the issue popup and the conversation windows all work the same way (IST-119).
//
// Bundles what each of them used to wire up by hand:
//   - its place in the modal stack (`modalStack`), so the one pressed last is drawn on top;
//   - its entry in the window registry (`dialogWindows`) — the window bar's list, tiling, expand;
//   - expand to fill the screen (the shared `.win-expanded`), optionally remembered;
//   - the bottom-right resize grip and the remembered place and size (`useResizableDialog`);
//   - a backdrop click that closes — but not the tail of a resize drag.
//
// The box wears `.win-box` (main.scss) for the frame every window shares. Header drag stays with
// `v-drag-handle` on the title bar: `v-drag-handle="dragEnabled"`.
import { computed, onMounted, onUnmounted, ref, type Ref } from 'vue'
import { useResizableDialog } from '@/composables/useResizableDialog'
import { isTopModal, modalZIndex, popModal, pushModal, raiseModal } from '@/utils/modalStack'
import {
  cascadeOffset,
  isWindowMinimized,
  multiWindow,
  nextWindowKey,
  registerWindow,
  setWindowExpanded,
  unregisterWindow,
  type WindowHooks,
} from '@/utils/dialogWindows'

export interface DialogWindowOptions {
  /** The box that moves — the element with `.win-box`. */
  el: Ref<HTMLElement | null>
  /** Prefix of the registry key, e.g. `chat`. */
  prefix: string
  kind: NonNullable<WindowHooks['kind']>
  /** Its button in the window list — the issue code, or 빠른 대화. */
  label: () => string
  /** The window's own close, with its unsaved-change checks. */
  close: () => void
  /** localStorage key for the place and size the user left it at. */
  placementKey: string
  /** localStorage key for the expand state; without one each window opens as a window. */
  expandKey?: string
  /**
   * False when the component is not a window at all (the issue detail *page*): it then keeps its
   * stack slot but takes no part in the window registry, resize or expand. Read once, at setup.
   */
  windowed?: boolean
}

export function useDialogWindow(opts: DialogWindowOptions) {
  const windowed = opts.windowed ?? true
  const windowKey = nextWindowKey(opts.prefix)
  const modalStackId = ref(0)
  const overlayZ = computed(() => modalZIndex(modalStackId.value))
  const isTop = () => isTopModal(modalStackId.value)
  const raise = () => raiseModal(modalStackId.value)

  // No remembered place on a phone: each window is full screen there, and the inline left/top/size
  // a restore leaves would beat the phone layout.
  const placed = windowed && window.innerWidth > 768
  const { isResizing } = useResizableDialog(
    opts.el,
    placed ? opts.placementKey : undefined,
    placed ? () => cascadeOffset(windowKey) : undefined,
  )

  const expanded = ref(windowed && !!opts.expandKey && localStorage.getItem(opts.expandKey) === '1')
  function toggleExpand(): void {
    if (!windowed) return
    expanded.value = !expanded.value
    if (opts.expandKey) localStorage.setItem(opts.expandKey, expanded.value ? '1' : '0')
    setWindowExpanded(windowKey, expanded.value)
  }

  /** Classes for the `.modal-overlay`. */
  const overlayClass = computed(() => windowed
    ? { 'win-mode': multiWindow.value, 'win-blur': multiWindow.value && !isTop(), 'win-min': isWindowMinimized(windowKey) }
    : {})
  /** Classes for the box. `expanded` stays for the components' own per-state rules. */
  const boxClass = computed(() => windowed
    ? { 'win-box': true, expanded: expanded.value, 'win-expanded': expanded.value }
    : {})
  /** Header drag is off while expanded and on a page. */
  const dragEnabled = computed(() => windowed && !expanded.value)

  /** A backdrop click closes — unless it is the tail of a resize drag that ended over it (RLY-5-58). */
  function onBackdrop(): void {
    if (!windowed || isResizing()) return
    opts.close()
  }

  onMounted(() => {
    modalStackId.value = pushModal()
    if (!windowed) return
    registerWindow(windowKey, () => opts.el.value, {
      close: opts.close,
      label: opts.label,
      kind: opts.kind,
      collapse: () => { if (expanded.value) toggleExpand() },
      expand: () => { if (!expanded.value) toggleExpand() },
      raise,
      isTop,
    })
    if (expanded.value) setWindowExpanded(windowKey, true)
  })
  onUnmounted(() => {
    popModal(modalStackId.value)
    unregisterWindow(windowKey)
  })

  return { windowKey, modalStackId, overlayZ, isTop, raise, expanded, toggleExpand, overlayClass, boxClass, dragEnabled, onBackdrop }
}
