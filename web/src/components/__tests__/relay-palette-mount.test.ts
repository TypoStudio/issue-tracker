// @vitest-environment happy-dom
//
// 빠른 검색 opens at all.
//
// A `const` read during setup before its declaration throws, and neither vue-tsc nor any other test
// saw it: nothing mounted the palette. `watch(flat, …)` evaluates the result list while setup is
// still running, which reached `workMode` before it existed and left Cmd+K doing nothing but logging
// "Cannot access 'workMode' before initialization". Mounting it, in each mode it opens in, is the
// check.
//
// Filed under `relay-*` because that is the glob `vitest.config.ts` runs.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

vi.mock('@/api/client', () => ({
  get: vi.fn(async () => ({ configured: true, tools: [], items: [] })),
  post: vi.fn(async () => ({})),
  patch: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))

async function mountPalette() {
  const { i18n } = await import('@/i18n')
  const CommandPalette = (await import('@/components/CommandPalette.vue')).default
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', name: 'home', component: { template: '<div />' } }],
  })
  await router.push('/')
  await router.isReady()
  return mount(CommandPalette, {
    global: {
      plugins: [i18n, router],
      directives: { 'drag-handle': {} },
      stubs: { AgentLiveDialog: true, LoadingInline: true, ImageLightbox: true },
    },
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
  sessionStorage.clear()
  localStorage.clear()
})

describe('빠른 검색 opens', () => {
  it('in search mode', async () => {
    const errors: unknown[] = []
    const wrapper = await mountPalette().catch((e) => {
      errors.push(e)
      return null
    })
    expect(errors).toEqual([])
    expect(wrapper!.find('.cmdk').exists()).toBe(true)
  })

  it('reopening into a conversation', async () => {
    // What a tab left mid-conversation restores: the palette opens straight into agent mode.
    sessionStorage.setItem('it-agent-conversation', JSON.stringify({ conversing: true, turns: [] }))
    const errors: unknown[] = []
    await mountPalette().catch((e) => errors.push(e))
    expect(errors).toEqual([])
  })
})
