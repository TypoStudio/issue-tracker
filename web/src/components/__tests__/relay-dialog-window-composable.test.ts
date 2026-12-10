// @vitest-environment happy-dom
//
// `useDialogWindow` — the one window behaviour the issue popup and the conversation windows share
// (IST-119).

import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'

import { useDialogWindow } from '@/composables/useDialogWindow'
import { expandedKey, windowList } from '@/utils/dialogWindows'

const mounted: VueWrapper[] = []
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount())
  localStorage.clear()
})

function win(label: string, opts: { windowed?: boolean; expandKey?: string } = {}) {
  const closed: string[] = []
  let api!: ReturnType<typeof useDialogWindow>
  const Comp = defineComponent({
    setup() {
      const el = ref<HTMLElement | null>(null)
      api = useDialogWindow({
        el,
        prefix: 'test',
        kind: 'chat',
        label: () => label,
        close: () => closed.push(label),
        placementKey: `test-box-${label}`,
        ...opts,
      })
      return () => h('div', { class: api.overlayClass.value }, [h('div', { ref: el, class: api.boxClass.value })])
    },
  })
  const wrapper = mount(Comp, { attachTo: document.body })
  mounted.push(wrapper)
  return { wrapper, api, closed }
}

describe('useDialogWindow', () => {
  it('registers the window and gives it the shared frame', async () => {
    const a = win('A')
    win('B')
    await a.wrapper.vm.$nextTick()
    expect(windowList.value.map((w) => w.label)).toEqual(['A', 'B'])
    expect(a.wrapper.find('.win-box').exists()).toBe(true)
    expect(a.wrapper.find('.win-mode').exists()).toBe(true)
  })

  it('expands to the shared size and takes part in the window bar', async () => {
    const a = win('A')
    win('B')
    a.api.toggleExpand()
    await a.wrapper.vm.$nextTick()
    expect(expandedKey.value).toBe(a.api.windowKey)
    expect(a.wrapper.find('.win-expanded').exists()).toBe(true)
    expect(a.api.dragEnabled.value).toBe(false)
    a.api.toggleExpand()
    expect(expandedKey.value).toBeNull()
  })

  it('remembers the expand state only when given a key', () => {
    const a = win('A', { expandKey: 'test-expand' })
    a.api.toggleExpand()
    expect(localStorage.getItem('test-expand')).toBe('1')
    expect(win('B', { expandKey: 'test-expand' }).api.expanded.value).toBe(true)
    expect(win('C').api.expanded.value).toBe(false)
  })

  it('closes on a backdrop click', () => {
    const a = win('A')
    a.api.onBackdrop()
    expect(a.closed).toEqual(['A'])
  })

  it('as a page it is no window: not listed, no frame, no expand, no backdrop close', () => {
    const p = win('P', { windowed: false })
    expect(windowList.value.some((w) => w.label === 'P')).toBe(false)
    expect(p.wrapper.find('.win-box').exists()).toBe(false)
    p.api.toggleExpand()
    expect(p.api.expanded.value).toBe(false)
    p.api.onBackdrop()
    expect(p.closed).toEqual([])
  })
})
