// Global dialog service — unified Promise-based custom dialog because window.confirm/alert
// does not work in Tauri webview.
//
// Usage:
//   const dialog = useDialog()
//   const ok = await dialog.confirm({ message: 'Delete this?', danger: true })
//   await dialog.alert({ message: 'Saved successfully' })

import { defineStore } from 'pinia'
import { ref } from 'vue'

export type DialogType = 'confirm' | 'alert' | 'prompt' | 'confirm3' | 'select'

export interface DialogSelectOption {
  value: string
  label: string
  /** Optional chip color (a theme hex). Rendered as a tinted pill when present. */
  color?: string
}

export interface DialogOptions {
  title?: string
  message: string
  danger?: boolean
  confirmLabel?: string
  cancelLabel?: string
  placeholder?: string
  requireMatch?: string   // prompt only: confirm enables only when the input matches this exactly
  defaultValue?: string   // prompt only: the initial input value
  extraLabel?: string     // confirm3 only: the label of the third button, placed between cancel and confirm
  options?: DialogSelectOption[]  // select only: the choices, one row each
}

interface InternalDialog extends DialogOptions {
  id: number
  type: DialogType
  resolve: (value: boolean | string | null) => void
}

let _nextId = 1

export const useDialogStore = defineStore('dialog', () => {
  const stack = ref<InternalDialog[]>([])

  function push(type: DialogType, opts: DialogOptions): Promise<boolean | string | null> {
    return new Promise((resolve) => {
      stack.value.push({
        id: _nextId++,
        type,
        ...opts,
        resolve,
      })
    })
  }

  function confirm(opts: DialogOptions): Promise<boolean> {
    return push('confirm', opts) as Promise<boolean>
  }

  function alert(opts: DialogOptions): Promise<void> {
    return push('alert', opts).then(() => undefined)
  }

  // A text-input prompt — resolves to the string on confirm, null on cancel.
  function prompt(opts: DialogOptions): Promise<string | null> {
    return push('prompt', opts).then((v) => (typeof v === 'string' ? v : null))
  }

  // A confirm with a third choice (extraLabel) beside cancel and confirm. Resolves to a string naming the button pressed.
  function confirm3(opts: DialogOptions): Promise<'confirm' | 'cancel' | 'extra'> {
    return push('confirm3', opts) as Promise<'confirm' | 'cancel' | 'extra'>
  }

  // A one-of-N picker — resolves to the chosen value, or null on cancel.
  function select(opts: DialogOptions): Promise<string | null> {
    return push('select', opts).then((v) => (typeof v === 'string' && v ? v : null))
  }

  function answer(value: boolean | string | null) {
    const top = stack.value.pop()
    if (top) top.resolve(value)
  }

  return { stack, confirm, alert, prompt, confirm3, select, answer }
})

export function useDialog() {
  const store = useDialogStore()
  return {
    confirm: (opts: DialogOptions) => store.confirm(opts),
    alert: (opts: DialogOptions) => store.alert(opts),
    prompt: (opts: DialogOptions) => store.prompt(opts),
    confirm3: (opts: DialogOptions) => store.confirm3(opts),
    select: (opts: DialogOptions) => store.select(opts),
  }
}
