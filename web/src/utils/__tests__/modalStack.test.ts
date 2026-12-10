// IST-8 — popups stack in the order they were opened, not in the order they are declared.
import { describe, expect, it } from 'vitest'

import { isTopModal, modalZIndex, popModal, pushModal, raiseModal, raiseOnPress } from '@/utils/modalStack'

describe('modalStack z-index', () => {
  it('draws the popup opened last on top, and closes back down in order', () => {
    const a = pushModal()
    const b = pushModal()
    expect(modalZIndex(b)!).toBeGreaterThan(modalZIndex(a)!)
    expect(isTopModal(b)).toBe(true)

    popModal(b)
    expect(modalZIndex(b)).toBeUndefined()
    expect(isTopModal(a)).toBe(true)
    popModal(a)
  })

  it('brings a clicked popup forward, ESC order included', () => {
    const issue = pushModal()
    const agent = pushModal()
    raiseModal(issue)
    expect(modalZIndex(issue)!).toBeGreaterThan(modalZIndex(agent)!)
    expect(isTopModal(issue)).toBe(true)
    popModal(issue)
    popModal(agent)
  })

  it('gives a popup that is not open no z-index, so the stylesheet decides', () => {
    expect(modalZIndex(0)).toBeUndefined()
  })
})

describe('raiseOnPress', () => {
  /** A press as the overlay's listener sees it: `closest` answers which overlay the target is in. */
  const press = (own: object, inside: object) =>
    ({ currentTarget: own, target: { closest: () => inside } }) as unknown as MouseEvent

  it('does not lift a dialog over a popup nested inside it', () => {
    const parent = pushModal()
    const child = pushModal()
    const parentEl = {}
    raiseOnPress(parent, press(parentEl, {}))
    expect(isTopModal(child)).toBe(true)

    raiseOnPress(parent, press(parentEl, parentEl))
    expect(isTopModal(parent)).toBe(true)
    popModal(parent)
    popModal(child)
  })
})
