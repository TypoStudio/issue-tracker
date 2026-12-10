// @vitest-environment happy-dom
//
// The bottom-right resize grip on the conversation dialogs (RLY-5-58).
//
// Reported as "the window grows by less than I move, and then it closes". Two faults, one after the
// other. `.modal-overlay` centres its child, so the browser's `resize: both` growth is re-centred
// every frame and the corner advances at half the pointer's speed — the pointer slides off the box
// it is holding. It lands on the backdrop, and the release there was read as a click on the
// backdrop, which closed the dialog and lost the conversation.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref, withDirectives } from 'vue'
import { mount } from '@vue/test-utils'

import { useResizableDialog } from '@/composables/useResizableDialog'
import { vDragHandle } from '@/directives/dragHandle'

/** A dialog-shaped box whose rect we control, mounted the way the real overlay mounts one. */
function harness(
  rect = { left: 100, top: 50, right: 500, bottom: 450 },
  storageKey?: string,
) {
  const closed: string[] = []
  const Dialog = defineComponent({
    setup() {
      const modalEl = ref<HTMLElement | null>(null)
      const { isResizing } = useResizableDialog(modalEl, storageKey)
      function onBackdrop() {
        if (isResizing()) return
        closed.push('close')
      }
      return () =>
        h('div', { class: 'overlay', onClick: onBackdrop }, [
          h('div', { class: 'box', ref: modalEl }),
        ])
    },
  })
  const wrapper = mount(Dialog, { attachTo: document.body })
  const box = wrapper.find('.box').element as HTMLElement
  box.getBoundingClientRect = () =>
    ({
      ...rect,
      width: rect.right - rect.left,
      height: rect.bottom - rect.top,
      x: rect.left,
      y: rect.top,
      toJSON: () => ({}),
    }) as DOMRect
  return { wrapper, box, closed }
}

function pointerDown(box: HTMLElement, clientX: number, clientY: number) {
  const event = new Event('pointerdown', { bubbles: true }) as PointerEvent
  Object.assign(event, { clientX, clientY, button: 0 })
  box.dispatchEvent(event)
}

describe('the conversation dialog resize grip', () => {
  it('pins the box where it is, so growth can only move the corner', () => {
    // Unpinned, the overlay re-centres what the drag grows and the corner keeps only half the
    // pointer's movement. Pinned, the left and top edges cannot move, so the corner is the only
    // thing that does — which is what makes the grip follow the pointer.
    const { box } = harness()
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ resize: 'both' } as never)

    pointerDown(box, 495, 445)

    expect(box.style.position).toBe('fixed')
    expect(box.style.left).toBe('100px')
    expect(box.style.top).toBe('50px')
    // A centred flex child can carry auto margins, which would keep re-centring it.
    expect(box.style.margin).toBe('0px')
  })

  it('leaves a press that is not on the grip alone', () => {
    const { box } = harness()
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ resize: 'both' } as never)

    pointerDown(box, 200, 200)

    expect(box.style.position).toBe('')
  })

  it('does not pin an expanded dialog, which has no grip to press', () => {
    const { box } = harness()
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ resize: 'none' } as never)

    pointerDown(box, 495, 445)

    expect(box.style.position).toBe('')
  })

  it('does not close when a drag happens to end over the backdrop', async () => {
    const { wrapper, box, closed } = harness()
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ resize: 'both' } as never)

    pointerDown(box, 495, 445)
    await wrapper.find('.overlay').trigger('click')

    expect(closed).toEqual([])
  })

  it('still closes on a plain backdrop click', async () => {
    const { wrapper, closed } = harness()

    await wrapper.find('.overlay').trigger('click')

    expect(closed).toEqual(['close'])
  })

  it('closes again once the drag has been released', async () => {
    const { wrapper, box, closed } = harness()
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ resize: 'both' } as never)

    pointerDown(box, 495, 445)
    window.dispatchEvent(new Event('pointerup'))
    // The flag is cleared a tick later, so the click that ends the drag still sees it.
    await new Promise((resolve) => setTimeout(resolve, 0))
    await wrapper.find('.overlay').trigger('click')

    expect(closed).toEqual(['close'])
  })
})

describe('remembering where the user put it (RLY-5-59)', () => {
  const KEY = 'it-test-dialog-box'

  beforeEach(() => localStorage.clear())

  it('folds a header drag\u2019s transform into the pinned position', () => {
    // `v-drag-handle` moves the box with a transform while its layout box stays centred, and the
    // rect already includes that offset. Pinning left/top to the rect while leaving the transform
    // applied moved the box by the drag distance a second time — a dialog dragged to the corner
    // jumped away the moment its grip was touched.
    const { box } = harness()
    box.style.transform = 'translate(180px, 90px)'
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ resize: 'both' } as never)

    pointerDown(box, 495, 445)

    expect(box.style.transform).toBe('none')
    // The rect it was pinned to is the one the transform produced, so the box does not move.
    expect(box.style.left).toBe('100px')
    expect(box.style.top).toBe('50px')
  })

  it('stores the box on release and restores it next time', () => {
    const first = harness({ left: 300, top: 120, right: 900, bottom: 700 }, KEY)
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ resize: 'both' } as never)

    pointerDown(first.box, 895, 695)
    window.dispatchEvent(new Event('pointerup'))
    first.wrapper.unmount()

    const second = harness({ left: 0, top: 0, right: 10, bottom: 10 }, KEY)
    expect(second.box.style.left).toBe('300px')
    expect(second.box.style.top).toBe('120px')
    expect(second.box.style.width).toBe('600px')
    expect(second.box.style.height).toBe('580px')
  })

  it('pulls a remembered box back onto a screen that got smaller', () => {
    // The display it was put on may be gone. A dialog restored past the edge is one the user
    // cannot grab, so the size is capped to the viewport and the corner stays reachable.
    localStorage.setItem(KEY, JSON.stringify({ left: 5000, top: 4000, width: 9000, height: 8000 }))

    const { box } = harness({ left: 0, top: 0, right: 10, bottom: 10 }, KEY)

    expect(Number.parseInt(box.style.left, 10)).toBeLessThanOrEqual(window.innerWidth)
    expect(Number.parseInt(box.style.top, 10)).toBeLessThanOrEqual(window.innerHeight)
    expect(Number.parseInt(box.style.width, 10)).toBeLessThanOrEqual(window.innerWidth)
    expect(Number.parseInt(box.style.height, 10)).toBeLessThanOrEqual(window.innerHeight)
  })

  it('opens centred when nothing was stored', () => {
    const { box } = harness({ left: 0, top: 0, right: 10, bottom: 10 }, KEY)

    expect(box.style.left).toBe('')
    expect(box.style.position).toBe('')
  })

  it('ignores a stored value that is not a box', () => {
    localStorage.setItem(KEY, '{"left":"nope"}')

    const { box } = harness({ left: 0, top: 0, right: 10, bottom: 10 }, KEY)

    expect(box.style.left).toBe('')
  })
})

describe('dragging by the title bar (IST-57)', () => {
  it('moves with the pointer from the first move, when the box opened with an offset', () => {
    // A window opened beside others is shifted with a translate (`cascadeOffset`). The header's
    // drag read that translate before the box was pinned, `pin` folded the same offset into
    // left/top, and the first move applied it again — the window jumped away from the pointer.
    // The earlier tests stub getComputedStyle without a transform, which would hide the offset.
    vi.restoreAllMocks()
    const rect = { left: 128, top: 78, right: 528, bottom: 478 }
    const Dialog = defineComponent({
      setup() {
        const modalEl = ref<HTMLElement | null>(null)
        useResizableDialog(modalEl)
        return () =>
          h('div', { class: 'box', ref: modalEl, style: 'transform: translate(28px, 28px)' }, [
            withDirectives(h('header', { class: 'head' }), [[vDragHandle, true]]),
          ])
      },
    })
    const wrapper = mount(Dialog, { attachTo: document.body })
    const box = wrapper.find('.box').element as HTMLElement
    const head = wrapper.find('.head').element as HTMLElement
    box.getBoundingClientRect = () =>
      ({ ...rect, width: 400, height: 400, x: rect.left, y: rect.top, toJSON: () => ({}) }) as DOMRect
    head.setPointerCapture = () => {}
    head.releasePointerCapture = () => {}

    const down = new Event('pointerdown', { bubbles: true, cancelable: true })
    Object.assign(down, { clientX: 200, clientY: 90, button: 0, pointerId: 1 })
    head.dispatchEvent(down)
    const move = new Event('pointermove', { bubbles: true })
    Object.assign(move, { clientX: 210, clientY: 95, pointerId: 1 })
    head.dispatchEvent(move)

    expect(box.style.left).toBe('128px')
    expect(box.style.top).toBe('78px')
    // Only the pointer's own travel — not the cascade offset on top of it.
    expect(box.style.transform).toBe('translate(10px, 5px)')
    wrapper.unmount()
  })
})
