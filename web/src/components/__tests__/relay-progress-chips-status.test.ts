// @vitest-environment happy-dom
//
// The status pill on an agent row changes the issue's status (IST-115-4) with 이슈관리's own status
// menu (IssueStatusMenu): the status popup, then the 해결상태 popup on the way into done.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

const issue = { id: 'iss_1', code: 'FON-1', title: '폰트', projectId: 'p1', status: 'in_progress', links: [] }

const api = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
}))
vi.mock('@/api/client', () => ({
  get: api.get,
  patch: api.patch,
  post: vi.fn(async () => ({})),
  put: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))

beforeEach(async () => {
  setActivePinia(createPinia())
  // Categories come from the org's status config at runtime; the done rule reads them.
  const { statusCategoryMap } = await import('@/utils/issue')
  Object.assign(statusCategoryMap, { backlog: 'todo', in_progress: 'doing', review: 'doing', done: 'done' })
  document.body.innerHTML = ''
  // The status cache in useIssueProgress is module-wide, so each case uses its own code.
  api.get.mockReset().mockImplementation(async (url: string) => ({ ...issue, code: decodeURIComponent(url.split('/').pop()!) }))
  api.patch.mockReset().mockImplementation(async (_url: string, body: Record<string, unknown>) => ({ ...issue, ...body }))
})

async function mountChips(code: string, editable: boolean) {
  const { useIssueStore } = await import('@/stores/issueStore')
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const store = useIssueStore()
  store.statusOptions = ['backlog', 'in_progress', 'review', 'done'] as never
  store.projects = [{ id: 'p1', prefix: 'FON', name: '폰트' }] as never
  const ProgressChips = (await import('@/components/ProgressChips.vue')).default
  const wrapper = mount(ProgressChips, { props: { code, editable }, global: { plugins: [i18n] }, attachTo: document.body })
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0))
  return { wrapper, store }
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
}

/** The popups are teleported to <body>; an entry is picked by its position. */
async function pick(index: number, expected: number) {
  const items = document.body.querySelectorAll<HTMLElement>('.hf-item')
  expect(items.length).toBe(expected)
  items[index]!.click()
  await settle()
}

async function openMenu(wrapper: Awaited<ReturnType<typeof mountChips>>['wrapper']) {
  await wrapper.find('[data-test="pc-status"]').trigger('click')
  await settle()
}

describe('editable status pill', () => {
  it('is a plain label unless editable', async () => {
    const { wrapper } = await mountChips('FON-1', false)
    expect(wrapper.find('[data-test="pc-status"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('진행')
  })

  it('looks like 이슈관리’s status chip, chevron and all', async () => {
    const { wrapper } = await mountChips('FON-5', true)
    const pill = wrapper.find('[data-test="pc-status"]')
    expect(pill.element.tagName).toBe('BUTTON')
    expect(pill.classes()).toContain('pill')
    expect(pill.classes()).not.toContain('pill-sm')
    expect(pill.find('.pill-chev').exists()).toBe(true)
  })

  // The menu used to be created already open, and HeaderFilter only places itself when `open`
  // turns on — so it sat at the window's top-left corner instead of under the chip.
  it('opens the menu under the chip, not at the corner of the window', async () => {
    const { wrapper } = await mountChips('FON-6', true)
    const pill = wrapper.find('[data-test="pc-status"]').element as HTMLElement
    pill.getBoundingClientRect = () =>
      ({ top: 300, bottom: 320, left: 240, right: 300, width: 60, height: 20, x: 240, y: 300, toJSON: () => ({}) }) as DOMRect
    await openMenu(wrapper)
    const drop = document.body.querySelector<HTMLElement>('.hf-dropdown-fixed')!
    expect(drop.style.top).toBe('324px')
    expect(drop.style.left).toBe('240px')
  })

  it('saves the picked status to that issue and shows it', async () => {
    const { wrapper } = await mountChips('FON-2', true)
    await openMenu(wrapper)
    await pick(2, 4) // review

    expect(api.patch).toHaveBeenCalledWith('/manage/issues/p1/iss_1', { status: 'review' }, expect.anything())
    expect(wrapper.find('[data-test="pc-status"]').text()).toContain('리뷰')
  })

  it('asks for the 해결상태 in the list’s second popup on the way into done, and sends it', async () => {
    const { wrapper, store } = await mountChips('FON-3', true)
    store.resolutionOptions = ['fixed', 'wontfix'] as never
    await openMenu(wrapper)
    await pick(3, 4) // done → the 해결상태 popup replaces the status popup
    expect(api.patch).not.toHaveBeenCalled()
    await pick(0, 2) // fixed

    expect(api.patch).toHaveBeenCalledWith('/manage/issues/p1/iss_1', { status: 'done', resolution: 'fixed' }, expect.anything())
  })

  it('changes nothing when the 해결상태 popup is dismissed', async () => {
    const { wrapper, store } = await mountChips('FON-4', true)
    store.resolutionOptions = ['fixed'] as never
    await openMenu(wrapper)
    await pick(3, 4)
    document.body.querySelector<HTMLElement>('.hf-overlay')!.click()
    await settle()

    expect(api.patch).not.toHaveBeenCalled()
    expect(wrapper.find('[data-test="pc-status"]').text()).toContain('진행')
  })
})
