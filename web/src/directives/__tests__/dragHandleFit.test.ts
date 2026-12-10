// @vitest-environment happy-dom
//
// IST-106: a window resize pulls free-floating popups back inside the window.

import { beforeEach, describe, expect, it } from 'vitest'

import { vDragHandle } from '@/directives/dragHandle'

/** A box whose rect follows its translate, as a real layout would. */
function popup(base: { left: number; top: number; width: number; height: number }) {
  const box = document.createElement('div')
  const head = document.createElement('div')
  box.appendChild(head)
  document.body.appendChild(box)
  box.getBoundingClientRect = () => {
    const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(box.style.transform)
    const x = m ? Number(m[1]) : 0
    const y = m ? Number(m[2]) : 0
    const left = base.left + x
    const top = base.top + y
    return { left, top, right: left + base.width, bottom: top + base.height, width: base.width, height: base.height } as DOMRect
  }
  vDragHandle.mounted!(head, { value: undefined } as never, null as never, null as never)
  return { box, head }
}

function resizeTo(w: number, h: number) {
  Object.assign(window, { innerWidth: w, innerHeight: h })
  window.dispatchEvent(new Event('resize'))
  return new Promise((r) => requestAnimationFrame(() => r(null)))
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('popup fit on window resize', () => {
  it('pulls a popup back inside a smaller window', async () => {
    const { box } = popup({ left: 600, top: 400, width: 300, height: 200 })
    await resizeTo(800, 500)
    expect(box.style.transform).toBe('translate(-100px, -100px)')
  })

  it('keeps the top-left corner on screen when the popup is larger than the window', async () => {
    const { box } = popup({ left: 50, top: 20, width: 900, height: 700 })
    await resizeTo(600, 400)
    expect(box.style.transform).toBe('translate(-50px, -20px)')
  })

  it('returns to where the user had it when the window grows again', async () => {
    const { box } = popup({ left: 600, top: 400, width: 300, height: 200 })
    await resizeTo(800, 500)
    await resizeTo(1400, 900)
    expect(box.style.transform).toBe('translate(0px, 0px)')
  })

  it('leaves an arranged (tiled) window to the arrangement', async () => {
    const { box } = popup({ left: 600, top: 400, width: 300, height: 200 })
    box.style.setProperty('width', '300px', 'important')
    await resizeTo(800, 500)
    expect(box.style.transform).toBe('')
  })
})
