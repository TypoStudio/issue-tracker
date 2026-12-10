// Shared ESC and close handling for modals.
// - Registers in modalStack so `hasOpenModal()` makes lower ESC handlers (the sidebar, views, …) yield.
// - Only the topmost modal on the stack handles ESC (isTopModal), and stopPropagation keeps other handlers from firing at the same time.
// - When isDirty() is true, the shared "discard changes" confirmation runs before closing.
//
// Component modals (which mount and unmount themselves):
//   const { requestClose } = useModalDismiss({ onClose: () => emit('close'), isDirty: isDirtyNow })
// Modals embedded in a view (toggled by v-if):
//   const { requestClose } = useToggleModalDismiss(formOpen, { onClose: closeForm, isDirty })
// Wiring the overlay click and cancel button through requestClose too puts every close path behind the same dirty check.
import { computed, onMounted, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { pushModal, popModal, isTopModal, modalZIndex, raiseModal } from '@/utils/modalStack'
import { useDialog } from '@/stores/dialogStore'

export interface ModalDismissOptions {
  /** The actual close action (emit('close'), …) */
  onClose: () => void
  /** Whether there are unsaved changes. When true, confirm before closing. */
  isDirty?: () => boolean
  /** When false, ESC and close requests are ignored (while processing, say). Defaults to true. */
  canDismiss?: () => boolean
  /** Called when "discard and leave" is chosen while dirty (to delete a saved draft, for instance) */
  onDiscard?: () => void
  /** Adds a third option to the dirty-close confirmation ("save draft", say). Choosing it calls onExtra and then closes. */
  extra?: { label: string; onExtra: () => void }
}

// The shared core: manages a single modalStack token and wires ESC through to requestClose.
function createDismiss(opts: ModalDismissOptions) {
  const dialog = useDialog()
  const { t } = useI18n()
  // A ref so `zIndex` below follows registration.
  const id = ref(0)

  async function confirmIfDirty(): Promise<boolean> {
    if (!opts.isDirty?.()) return true
    return dialog.confirm({
      message: t('common.discardChanges'),
      danger: true,
      confirmLabel: t('common.discardConfirm'),
      cancelLabel: t('common.discardCancel'),
    })
  }

  async function requestClose() {
    if (opts.canDismiss && !opts.canDismiss()) return
    if (!opts.isDirty?.()) { opts.onClose(); return }
    if (opts.extra) {
      const result = await dialog.confirm3({
        message: t('common.discardChanges'),
        danger: true,
        confirmLabel: t('common.discardConfirm'),
        cancelLabel: t('common.discardCancel'),
        extraLabel: opts.extra.label,
      })
      if (result === 'cancel') return
      if (result === 'extra') opts.extra.onExtra()
      else opts.onDiscard?.()
      opts.onClose()
      return
    }
    if (!(await confirmIfDirty())) return
    opts.onDiscard?.()
    opts.onClose()
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return
    if (!isTopModal(id.value)) return
    if (opts.canDismiss && !opts.canDismiss()) return
    e.stopPropagation()
    void requestClose()
  }

  function register() {
    id.value = pushModal()
    window.addEventListener('keydown', onKeydown)
  }
  function unregister() {
    if (!id.value) return
    popModal(id.value)
    window.removeEventListener('keydown', onKeydown)
    id.value = 0
  }

  // Whether this modal is the one on top. Exposed for components that listen for keys at the
  // window (the palette does, so its shortcuts survive focus leaving the input) and must yield
  // while a dialog sits above them.
  const isTop = () => isTopModal(id.value)
  // Bind on the overlay: `:style="{ zIndex }"`. Undefined while not registered (inline mode), which
  // leaves the stylesheet's value in charge.
  const zIndex = computed(() => modalZIndex(id.value))

  // Brings this modal back to the top of the stack while it stays open.
  const raise = () => raiseModal(id.value)

  return { requestClose, confirmIfDirty, register, unregister, isTop, zIndex, raise }
}

/** For component modals where being mounted means being open. Skips registration when enabled() is false (inline mode, for instance). */
export function useModalDismiss(opts: ModalDismissOptions & { enabled?: () => boolean }) {
  const core = createDismiss(opts)
  onMounted(() => {
    if (opts.enabled && !opts.enabled()) return
    core.register()
  })
  onBeforeUnmount(core.unregister)
  return { requestClose: core.requestClose, confirmIfDirty: core.confirmIfDirty, isTop: core.isTop, zIndex: core.zIndex, raise: core.raise }
}

/** For view-embedded modals toggled by v-if. Registers and unregisters as isOpen changes. */
export function useToggleModalDismiss(isOpen: Ref<boolean>, opts: ModalDismissOptions) {
  const core = createDismiss(opts)
  watch(
    isOpen,
    (open) => { if (open) core.register(); else core.unregister() },
    { immediate: true },
  )
  onBeforeUnmount(core.unregister)
  return { requestClose: core.requestClose, confirmIfDirty: core.confirmIfDirty, isTop: core.isTop, zIndex: core.zIndex }
}
