// The composer's attachment chips: drop, paste, upload, preview (RLY-3-5).
//
// The palette has had this since the desktop app, but inline — a drag counter, a base64 loop and a
// `MAX_DROP_BYTES` const in `CommandPalette.vue`. The live conversation needs the same behaviour,
// and a second copy of "how a dropped file becomes something the agent can read" is a second place
// to get the encoding wrong. So it lives here, once.
//
// What a caller holds is a **handle**, never a path: the relay mints `att_` ids and the Tauri
// target mints staged file paths, and only the transport knows which. `take()` hands them to
// `sendPrompt`, which is the only thing that resolves them.

import { computed, ref } from 'vue'

import { agentSupports } from '@/stores/agentTargetStore'
import { readAttachmentPreview, stageDroppedFile } from '@/utils/localAgent'

/** Beyond this the upload costs more than the attachment is worth. The app refuses it too. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

/** One chip in the composer. `handle` is null until the upload finishes. */
export interface AttachmentChip {
  /** Stable across the upload, unlike `handle` — Vue keys the chip on it. */
  key: string
  name: string
  size: number
  /** Bytes the target has accepted so far. Equals `size` once the upload is done. */
  sent: number
  state: 'uploading' | 'ready' | 'failed'
  handle: string | null
  /** Data URL for an image small enough to inline, `''` once it is known there is none. */
  preview?: string
  /** i18n key or message, when `state` is `failed`. */
  error?: string
}

let counter = 0

export interface AgentAttachmentsOptions {
  /** Which conversation the files belong to. Undefined means the composer's own bucket. */
  conversationId?: () => string | undefined
  /** Called with a user-facing message when a file could not be attached. */
  onError?: (message: string) => void
  /**
   * Per-file ceiling in bytes, e.g. the project's upload limit (IST-7). Never above
   * `MAX_ATTACHMENT_BYTES` — that one is the app's own refusal, not a preference.
   */
  maxBytes?: () => number
  /**
   * True while there is no conversation to upload into yet (the palette before its first
   * message). Files are kept in the browser until `takeHeld()` hands them to whoever starts it —
   * an id uploaded elsewhere would not resolve in the conversation the message is sent to.
   */
  hold?: () => boolean
}

export function useAgentAttachments(options: AgentAttachmentsOptions = {}) {
  const chips = ref<AttachmentChip[]>([])
  const dragOver = ref(false)
  // Counted, not a boolean: `dragleave` fires on every child the pointer crosses, so a plain flag
  // switches the overlay off halfway across the panel.
  let dragCounter = 0
  const held = new Map<string, File>()

  /**
   * Whether this target can take a file at all.
   *
   * `direct`, not `native`: a file on the *browser's* computer has to be uploaded, and no
   * confirmation window on the other machine can do that for it. A target that answers anything
   * else gets no drop zone rather than a chip that goes nowhere (design §3).
   */
  const canAttach = computed(() => agentSupports('attachments') === 'direct')

  const uploading = computed(() => chips.value.some((c) => c.state === 'uploading'))

  const limit = computed(() => Math.min(options.maxBytes?.() || MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_BYTES))

  async function add(files: File[]): Promise<void> {
    if (!canAttach.value) return
    for (const file of files) {
      if (file.size > limit.value) {
        options.onError?.(file.name)
        continue
      }
      const chip: AttachmentChip = {
        key: `att-chip-${++counter}`,
        name: file.name,
        size: file.size,
        sent: 0,
        state: 'uploading',
        handle: null,
      }
      // On screen before the first byte moves: a chip that appears at once and fills in reads
      // better than a pause with nothing to show for it.
      chips.value = [...chips.value, chip]
      if (options.hold?.()) void hold(chip, file)
      else void upload(chip, file)
    }
  }

  async function upload(chip: AttachmentChip, file: File): Promise<void> {
    try {
      const data = await toBase64(file)
      const handle = await stageDroppedFile(file.name, data, {
        mime: file.type || undefined,
        conversationId: options.conversationId?.(),
        onProgress: (sent) => patch(chip.key, { sent }),
      })
      patch(chip.key, { handle, state: 'ready', sent: file.size })
      // An image previews from the bytes this browser already holds (IST-38): the relay app only
      // inlines images under ~48 KB, so asking it left every ordinary screenshot without a
      // thumbnail.
      if (file.type.startsWith('image/')) {
        patch(chip.key, { preview: `data:${file.type};base64,${data}` })
        return
      }
      // After the chip is settled, because a thumbnail is decoration and a failed one must not
      // make the attachment look broken.
      const preview = await readAttachmentPreview(handle).catch(() => null)
      patch(chip.key, { preview: preview ?? '' })
    } catch (e) {
      patch(chip.key, { state: 'failed', error: messageOf(e) })
    }
  }

  async function hold(chip: AttachmentChip, file: File): Promise<void> {
    held.set(chip.key, file)
    patch(chip.key, { state: 'ready', sent: file.size })
    if (file.type.startsWith('image/')) {
      patch(chip.key, { preview: `data:${file.type};base64,${await toBase64(file)}` })
    }
  }

  /** The held files and how their chips look, without clearing — the start may still fail. */
  function takeHeld(): { files: File[]; shown: { name: string; preview?: string }[] } {
    const kept = chips.value.filter((c) => held.has(c.key))
    return {
      files: kept.map((c) => held.get(c.key) as File),
      shown: kept.map((c) => ({ name: c.name, preview: c.preview || undefined })),
    }
  }

  function patch(key: string, fields: Partial<AttachmentChip>): void {
    chips.value = chips.value.map((c) => (c.key === key ? { ...c, ...fields } : c))
  }

  function remove(key: string): void {
    held.delete(key)
    chips.value = chips.value.filter((c) => c.key !== key)
  }

  /**
   * The handles to send, and a cleared composer.
   *
   * Only the finished ones: a half-uploaded file has no handle the agent could open, and sending
   * the question without it is better than blocking the send on bytes that may never arrive.
   */
  function take(): string[] {
    const ready = chips.value.filter((c) => c.state === 'ready' && c.handle)
    chips.value = chips.value.filter((c) => c.state === 'uploading')
    held.clear()
    return ready.map((c) => c.handle as string)
  }

  function clear(): void {
    held.clear()
    chips.value = []
  }

  // ---- drop and paste ----

  function onDragEnter(e: DragEvent): void {
    if (!canAttach.value) return
    if (!e.dataTransfer?.types?.includes('Files')) return
    dragCounter++
    dragOver.value = true
  }

  function onDragLeave(): void {
    dragCounter--
    if (dragCounter <= 0) {
      dragCounter = 0
      dragOver.value = false
    }
  }

  function onDrop(e: DragEvent): void {
    dragCounter = 0
    dragOver.value = false
    if (!canAttach.value) return
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (files.length) void add(files)
  }

  /**
   * A pasted image. Only `kind === 'file'` items, so pasting text into the textarea still types.
   */
  function onPaste(e: ClipboardEvent): void {
    if (!canAttach.value) return
    const files = Array.from(e.clipboardData?.items ?? [])
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((file): file is File => !!file)
    if (!files.length) return
    e.preventDefault()
    void add(files)
  }

  return {
    chips,
    canAttach,
    uploading,
    limit,
    dragOver,
    add,
    remove,
    take,
    takeHeld,
    clear,
    onDragEnter,
    onDragLeave,
    onDrop,
    onPaste,
  }
}

export async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  // Chunked: `String.fromCharCode(...bytes)` blows the argument limit on anything sizeable.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message
  return String(e)
}
