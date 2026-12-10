// The composer's chips (RLY-3-5): what the user sees while a file is on its way, and what the
// send actually carries.
//
// Filed under `relay-*` with the other component-side relay tests rather than beside the
// composable, because that is the glob `vitest.config.ts` runs and widening it would turn a
// deliberately narrow setup into a general component suite.
//
// The transport is stubbed, because what is under test is the chip's *state machine* — a chip is
// on screen before the first byte moves, it fills in as the upload reports progress, a failure
// says so rather than disappearing, and `take()` hands over only the finished handles. How the
// bytes travel is `LocalRelayTransport.test.ts`'s subject.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const stage = vi.fn()
const preview = vi.fn()
const supports = vi.fn(() => 'direct')

vi.mock('@/utils/localAgent', () => ({
  stageDroppedFile: (...args: unknown[]) => stage(...args),
  readAttachmentPreview: (...args: unknown[]) => preview(...args),
}))
vi.mock('@/stores/agentTargetStore', () => ({
  agentSupports: () => supports(),
}))

const { useAgentAttachments, MAX_ATTACHMENT_BYTES } = await import('@/composables/useAgentAttachments')

/** A `File` without jsdom: only `name`, `size`, `type` and `arrayBuffer` are ever read. */
function fakeFile(name: string, bytes: number[], type = ''): File {
  const buffer = new Uint8Array(bytes)
  return {
    name,
    size: bytes.length,
    type,
    arrayBuffer: async () => buffer.buffer,
  } as unknown as File
}

/** Lets every queued microtask run — the upload is started without being awaited. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('useAgentAttachments', () => {
  beforeEach(() => {
    stage.mockReset()
    preview.mockReset()
    supports.mockReturnValue('direct')
    preview.mockResolvedValue(null)
  })

  it('shows a chip before the upload finishes and fills it in as it goes', async () => {
    let report: ((sent: number, total: number) => void) | undefined
    let finish: ((handle: string) => void) | undefined
    stage.mockImplementation((_name, _data, options) => {
      report = options.onProgress
      return new Promise<string>((resolve) => {
        finish = resolve
      })
    })

    const attachments = useAgentAttachments()
    void attachments.add([fakeFile('shot.png', [1, 2, 3, 4], 'image/png')])
    await settle()

    // On screen at once, with nothing sent yet.
    expect(attachments.chips.value).toHaveLength(1)
    expect(attachments.chips.value[0]).toMatchObject({
      name: 'shot.png',
      size: 4,
      sent: 0,
      state: 'uploading',
      handle: null,
    })
    // A half-uploaded file has no handle to send, so `take` leaves it alone.
    expect(attachments.take()).toEqual([])
    expect(attachments.chips.value).toHaveLength(1)

    report?.(2, 4)
    await settle()
    expect(attachments.chips.value[0]?.sent).toBe(2)

    finish?.('att_one')
    await settle()
    expect(attachments.chips.value[0]).toMatchObject({
      state: 'ready',
      handle: 'att_one',
      sent: 4,
    })
  })

  it('holds files in the browser while there is no conversation yet', async () => {
    const attachments = useAgentAttachments({ conversationId: () => '', hold: () => true })
    const file = fakeFile('a.png', [104, 105], 'image/png')

    await attachments.add([file])
    await settle()

    // Nothing reached the target: an id uploaded before the conversation exists resolves nowhere.
    expect(stage).not.toHaveBeenCalled()
    expect(attachments.chips.value[0]).toMatchObject({ state: 'ready', handle: null })
    const { files, shown } = attachments.takeHeld()
    expect(files).toEqual([file])
    expect(shown).toEqual([{ name: 'a.png', preview: 'data:image/png;base64,aGk=' }])
  })

  it('passes the drop through to the target with its mime and conversation', async () => {
    stage.mockResolvedValue('att_one')
    const attachments = useAgentAttachments({ conversationId: () => 'conv_1' })

    await attachments.add([fakeFile('a.png', [104, 105], 'image/png')])
    await settle()

    const [name, data, options] = stage.mock.calls[0] as [string, string, Record<string, unknown>]
    expect(name).toBe('a.png')
    // Standard base64 of the bytes — the shape the palette's drop handler has always produced.
    expect(data).toBe(btoa('hi'))
    expect(options).toMatchObject({ mime: 'image/png', conversationId: 'conv_1' })
  })

  it('takes only the finished handles and clears them from the composer', async () => {
    stage.mockResolvedValueOnce('att_one').mockResolvedValueOnce('att_two')
    const attachments = useAgentAttachments()

    await attachments.add([fakeFile('a.txt', [1]), fakeFile('b.txt', [2])])
    await settle()

    expect(attachments.take()).toEqual(['att_one', 'att_two'])
    expect(attachments.chips.value).toEqual([])
  })

  it('keeps a failed upload on screen with its reason instead of dropping it', async () => {
    stage.mockRejectedValue(new Error('attachment_limit: 한 대화에는 첨부를 10개까지'))
    const attachments = useAgentAttachments()

    await attachments.add([fakeFile('a.txt', [1])])
    await settle()

    expect(attachments.chips.value[0]).toMatchObject({ state: 'failed', handle: null })
    expect(attachments.chips.value[0]?.error).toContain('attachment_limit')
    // And it is not sent: there is no handle behind it.
    expect(attachments.take()).toEqual([])
  })

  it('refuses a file over the ceiling before uploading anything, and says which one', async () => {
    const onError = vi.fn()
    const attachments = useAgentAttachments({ onError })

    await attachments.add([
      { name: 'huge.bin', size: MAX_ATTACHMENT_BYTES + 1, type: '' } as unknown as File,
    ])
    await settle()

    expect(onError).toHaveBeenCalledWith('huge.bin')
    expect(stage).not.toHaveBeenCalled()
    expect(attachments.chips.value).toEqual([])
  })

  it('holds a file to the caller limit, but never above the app ceiling (IST-7)', async () => {
    const onError = vi.fn()
    const attachments = useAgentAttachments({ onError, maxBytes: () => 3 })

    await attachments.add([fakeFile('big.png', [1, 2, 3, 4], 'image/png')])
    await settle()
    expect(onError).toHaveBeenCalledWith('big.png')
    expect(stage).not.toHaveBeenCalled()

    // A project limit above the app's ceiling does not raise it.
    const wide = useAgentAttachments({ maxBytes: () => MAX_ATTACHMENT_BYTES * 2 })
    expect(wide.limit.value).toBe(MAX_ATTACHMENT_BYTES)
  })

  it('previews an image from its own bytes and leaves the chip alone when the target has none', async () => {
    stage.mockResolvedValueOnce('att_img').mockResolvedValueOnce('att_zip')
    preview.mockResolvedValueOnce(null)
    const attachments = useAgentAttachments()

    await attachments.add([fakeFile('a.png', [1], 'image/png'), fakeFile('b.zip', [2])])
    await settle()

    // IST-38: not asked of the target, whose inline preview stops at ~48 KB — a screenshot is bigger.
    expect(attachments.chips.value[0]?.preview).toBe('data:image/png;base64,AQ==')
    expect(preview).toHaveBeenCalledTimes(1)
    expect(preview).toHaveBeenCalledWith('att_zip')
    // `''` rather than undefined: "asked, and there is none" is a different state from "not asked
    // yet", and the chip must stop showing a placeholder.
    expect(attachments.chips.value[1]?.preview).toBe('')
  })

  it('offers no drop zone on a target that cannot take a file', async () => {
    supports.mockReturnValue('unsupported')
    const attachments = useAgentAttachments()

    expect(attachments.canAttach.value).toBe(false)
    await attachments.add([fakeFile('a.txt', [1])])
    await settle()
    expect(stage).not.toHaveBeenCalled()
    expect(attachments.chips.value).toEqual([])
  })

  it('counts drag enters and leaves so a pointer crossing a child does not clear the overlay', () => {
    const attachments = useAgentAttachments()
    const drag = { dataTransfer: { types: ['Files'] } } as unknown as DragEvent

    attachments.onDragEnter(drag)
    attachments.onDragEnter(drag)
    expect(attachments.dragOver.value).toBe(true)

    attachments.onDragLeave()
    expect(attachments.dragOver.value).toBe(true)
    attachments.onDragLeave()
    expect(attachments.dragOver.value).toBe(false)
  })

  it('takes a pasted file and leaves pasted text to the textarea', async () => {
    stage.mockResolvedValue('att_one')
    const attachments = useAgentAttachments()
    const file = fakeFile('pasted.png', [1], 'image/png')

    const prevented = vi.fn()
    attachments.onPaste({
      clipboardData: { items: [{ kind: 'file', getAsFile: () => file }] },
      preventDefault: prevented,
    } as unknown as ClipboardEvent)
    await settle()
    expect(prevented).toHaveBeenCalled()
    expect(attachments.chips.value).toHaveLength(1)

    const notPrevented = vi.fn()
    attachments.onPaste({
      clipboardData: { items: [{ kind: 'string', getAsFile: () => null }] },
      preventDefault: notPrevented,
    } as unknown as ClipboardEvent)
    await settle()
    expect(notPrevented).not.toHaveBeenCalled()
    expect(attachments.chips.value).toHaveLength(1)
  })
})
