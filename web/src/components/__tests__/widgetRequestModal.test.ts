// @vitest-environment happy-dom
//
// IST-87 — the approval a site widget's request has to pass. It shows the origin the desktop shell
// observed for the calling document, the page's own claim only beside it, and exactly the text
// accepting would put in the composer; accept is held for a moment so a click already on its way
// cannot land on a prompt that just appeared.

import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

vi.mock('@/api/client', () => ({ get: vi.fn(async () => ({})), pendingRequests: { value: 0 } }))

const OBSERVED = 'https://admin.customer.example'

const BaseModalStub = {
  props: ['title'],
  emits: ['close'],
  template: '<div><h2>{{ title }}</h2><slot /><slot name="footer" :close="() => $emit(\'close\')" /></div>',
}

async function mountWith(claimed: string) {
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const { useAgentSessionStore } = await import('@/stores/agentSessionStore')
  const store = useAgentSessionStore()
  store.widgetRequest = {
    context: {
      trackerOrigin: window.location.origin,
      key: 'wk_abc',
      hostOrigin: OBSERVED,
      claimedHostOrigin: claimed,
      pageUrl: `${OBSERVED}/orders/1`,
    },
    widgetName: 'Customer admin',
    text: 'the exact prompt text',
    expiresAt: Date.now() + 60_000,
  }
  const accept = vi.spyOn(store, 'acceptWidgetRequest').mockReturnValue(true)
  const dismiss = vi.spyOn(store, 'dismissWidgetRequest')
  const WidgetRequestModal = (await import('@/components/WidgetRequestModal.vue')).default
  const wrapper = mount(WidgetRequestModal, {
    global: { plugins: [i18n], stubs: { BaseModal: BaseModalStub } },
  })
  return { wrapper, accept, dismiss, store }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the widget request approval', () => {
  it('shows the observed origin, the widget and the exact text', async () => {
    const { wrapper } = await mountWith(OBSERVED)
    expect(wrapper.find('[data-test="observed-origin"]').text()).toBe(OBSERVED)
    expect(wrapper.find('[data-test="preview"]').text()).toBe('the exact prompt text')
    expect(wrapper.text()).toContain('Customer admin')
    // The claim matches, so there is nothing to set beside it.
    expect(wrapper.text()).not.toContain('확인된 주소와 다름')
  })

  it('keeps a differing claim apart from the observation, and marks it', async () => {
    const { wrapper } = await mountWith('https://trusted.example')
    expect(wrapper.find('[data-test="observed-origin"]').text()).toBe(OBSERVED)
    expect(wrapper.text()).toContain('https://trusted.example')
    expect(wrapper.text()).toContain('확인된 주소와 다름')
  })

  it('accepts only after it has been on screen for a moment', async () => {
    const { wrapper, accept, store } = await mountWith(OBSERVED)
    const button = wrapper.find('[data-test="accept"]')
    expect(button.attributes('disabled')).toBeDefined()
    await button.trigger('click')
    expect(accept).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1_000)
    await wrapper.vm.$nextTick()
    expect(button.attributes('disabled')).toBeUndefined()
    await button.trigger('click')
    expect(accept).toHaveBeenCalledTimes(1)
    expect(accept).toHaveBeenCalledWith(store.widgetRequest)
  })

  it('dismisses on cancel', async () => {
    const { wrapper, dismiss, accept } = await mountWith(OBSERVED)
    const cancel = wrapper.findAll('button').find((b) => b.text() === '취소')
    await cancel!.trigger('click')
    expect(dismiss).toHaveBeenCalled()
    expect(accept).not.toHaveBeenCalled()
  })
})
