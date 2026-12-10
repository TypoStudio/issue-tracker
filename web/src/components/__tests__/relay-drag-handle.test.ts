// @vitest-environment happy-dom
//
// A title bar drags the dialog, not the strip it sits in (RLY-5-78).
//
// The directive moved `handle.parentElement`, which held for as long as every header was a direct
// child of its dialog. The palette then wrapped its header and its pickers in one block so the rule
// underneath would sit below both — and dragging started moving that block: the title bar slid
// across the panel while the conversation under it stayed where it was.

import { beforeEach, describe, expect, it } from 'vitest'

import { vDragHandle } from '@/directives/dragHandle'

/** Mounts the directive by hand — it is a plain DOM listener, so no component is needed. */
function attach(handle: HTMLElement) {
  vDragHandle.mounted!(handle, { value: undefined } as never, null as never, null as never)
}

function drag(handle: HTMLElement, by: { x: number; y: number }) {
  // `target` is read-only on an Event and is set by dispatching; only the pointer fields need
  // filling in, because happy-dom's Event has no PointerEvent constructor.
  const down = new Event('pointerdown', { bubbles: true }) as PointerEvent
  Object.assign(down, { button: 0, clientX: 0, clientY: 0, pointerId: 1 })
  handle.setPointerCapture = () => {}
  handle.releasePointerCapture = () => {}
  handle.dispatchEvent(down)

  const move = new Event('pointermove', { bubbles: true }) as PointerEvent
  Object.assign(move, { clientX: by.x, clientY: by.y, pointerId: 1 })
  handle.dispatchEvent(move)

  const up = new Event('pointerup', { bubbles: true }) as PointerEvent
  Object.assign(up, { pointerId: 1 })
  handle.dispatchEvent(up)
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('the drag handle', () => {
  it('moves the dialog even when the header sits inside a wrapper', () => {
    document.body.innerHTML = `
      <div id="box" data-drag-box>
        <div id="top">
          <div id="head"></div>
        </div>
        <div id="body"></div>
      </div>`
    const head = document.getElementById('head')!
    attach(head)

    drag(head, { x: 40, y: 25 })

    expect(document.getElementById('box')!.style.transform).toBe('translate(40px, 25px)')
    // The wrapper and the header itself stay exactly where they were.
    expect(document.getElementById('top')!.style.transform).toBe('')
    expect(head.style.transform).toBe('')
  })

  it('still moves the parent for a dialog that marks no box', () => {
    // Every other caller: `BaseModal` puts the handle directly on the card's header.
    document.body.innerHTML = `<div id="card"><div id="head"></div></div>`
    const head = document.getElementById('head')!
    attach(head)

    drag(head, { x: 10, y: -5 })

    expect(document.getElementById('card')!.style.transform).toBe('translate(10px, -5px)')
  })

  it('does not start a drag from a control inside the handle', () => {
    // The negative control, and the reason the header is grabbable at all: typing in the input and
    // pressing the close button must not move the window.
    document.body.innerHTML = `
      <div id="box" data-drag-box><div id="head"><input id="q" /></div></div>`
    const head = document.getElementById('head')!
    attach(head)

    const down = new Event('pointerdown', { bubbles: true }) as PointerEvent
    Object.assign(down, { button: 0, clientX: 0, clientY: 0, pointerId: 1 })
    document.getElementById('q')!.dispatchEvent(down)
    const move = new Event('pointermove', { bubbles: true }) as PointerEvent
    Object.assign(move, { clientX: 30, clientY: 30, pointerId: 1 })
    head.dispatchEvent(move)

    expect(document.getElementById('box')!.style.transform).toBe('')
  })
})
