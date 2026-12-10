// @vitest-environment happy-dom
//
// IST-106: a popup with `resize: both` resizes from every edge, not only the bottom-right grip.

import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { installEdgeResize } from '@/utils/edgeResize'
import { vDragHandle } from '@/directives/dragHandle'

function pointer(type: string, target: EventTarget, x: number, y: number) {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent
  Object.assign(ev, { button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y, pointerId: 1 })
  target.dispatchEvent(ev)
  return ev
}

/** A 400×300 box at (100, 100), with a header across its top. */
function popup() {
  document.body.innerHTML = `<div id="ov"><div id="box" style="resize: both; min-width: 200px; min-height: 100px"><div id="head"></div></div></div>`
  const box = document.getElementById('box')!
  box.getBoundingClientRect = () =>
    ({ left: 100, top: 100, right: 500, bottom: 400, width: 400, height: 300 }) as DOMRect
  return { box, head: document.getElementById('head')!, overlay: document.getElementById('ov')! }
}

beforeAll(() => {
  Object.assign(window, { innerWidth: 1200, innerHeight: 900 })
  installEdgeResize()
})
beforeEach(() => {
  document.body.innerHTML = ''
})

describe('edge resize', () => {
  it('grows the box to the left from its left edge, keeping the right edge put', () => {
    const { box } = popup()
    pointer('pointerdown', box, 102, 250)
    pointer('pointermove', window, 52, 250)
    pointer('pointerup', window, 52, 250)
    expect(box.style.left).toBe('50px')
    expect(box.style.width).toBe('450px')
    expect(box.style.position).toBe('fixed')
  })

  it('resizes from the top edge instead of dragging the header there', () => {
    const { box, head } = popup()
    head.setPointerCapture = () => {}
    vDragHandle.mounted!(head, { value: undefined } as never, null as never, null as never)
    pointer('pointerdown', head, 300, 102)
    pointer('pointermove', window, 300, 252)
    pointer('pointerup', window, 300, 252)
    // Shrunk by 150px from the top; the header drag never moved it.
    expect(box.style.top).toBe('250px')
    expect(box.style.height).toBe('150px')
    expect(box.style.transform).toBe('none')
  })

  it('stops at the min size', () => {
    const { box } = popup()
    pointer('pointerdown', box, 498, 250)
    pointer('pointermove', window, 100, 250)
    pointer('pointerup', window, 100, 250)
    expect(box.style.width).toBe('200px')
  })

  it('leaves the bottom-right grip to the browser and the middle of the box alone', () => {
    const { box } = popup()
    expect(pointer('pointerdown', box, 495, 395).defaultPrevented).toBe(false)
    expect(pointer('pointerdown', box, 300, 250).defaultPrevented).toBe(false)
    expect(box.style.position).toBe('')
  })

  it('does not close the popup when the release lands on the backdrop', () => {
    const { box, overlay } = popup()
    let closed = false
    overlay.addEventListener('click', () => { closed = true })
    pointer('pointerdown', box, 102, 250)
    pointer('pointerup', window, 20, 250)
    overlay.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(closed).toBe(false)
  })
})
