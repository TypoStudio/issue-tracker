// @vitest-environment happy-dom
//
// IssueStatusMenu (IST-115-4) — 이슈관리's status change, shared. `choose()` is how a status control
// of the caller's own (the side panel) still gets the 해결상태 step.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

beforeEach(async () => {
  setActivePinia(createPinia())
  document.body.innerHTML = ''
  const { statusCategoryMap } = await import('@/utils/issue')
  Object.assign(statusCategoryMap, { backlog: 'todo', in_progress: 'doing', done: 'done' })
})

async function mountMenu(issue: { projectId: string; status: string; resolution?: string | null }) {
  const { useIssueStore } = await import('@/stores/issueStore')
  const { i18n } = await import('@/i18n')
  const store = useIssueStore()
  store.statusOptions = ['backlog', 'in_progress', 'done', 'crm_open'] as never
  store.projects = [{ id: 'p1', prefix: 'FON', name: '폰트' }] as never
  store.resolutionOptions = ['fixed'] as never
  const IssueStatusMenu = (await import('@/components/IssueStatusMenu.vue')).default
  return mount(IssueStatusMenu, {
    props: { anchor: null, open: false, issue },
    global: { plugins: [i18n] },
    attachTo: document.body,
  })
}

const tick = () => new Promise((r) => setTimeout(r, 0))

describe('IssueStatusMenu', () => {
  it('offers the project’s own status set', async () => {
    const wrapper = await mountMenu({ projectId: 'p1', status: 'backlog' })
    await wrapper.setProps({ open: true })
    await tick()
    expect(document.body.querySelectorAll('.hf-item')).toHaveLength(3) // no crm_ statuses
  })

  it('passes a status straight through when no 해결상태 is needed', async () => {
    const wrapper = await mountMenu({ projectId: 'p1', status: 'backlog' })
    ;(wrapper.vm as unknown as { choose: (s: string) => void }).choose('in_progress')
    expect(wrapper.emitted('select')).toEqual([['in_progress']])
  })

  it('holds a done status until the 해결상태 is picked', async () => {
    const wrapper = await mountMenu({ projectId: 'p1', status: 'in_progress' })
    ;(wrapper.vm as unknown as { choose: (s: string) => void }).choose('done')
    await tick()
    expect(wrapper.emitted('select')).toBeUndefined()
    document.body.querySelector<HTMLElement>('.hf-item')!.click()
    await tick()
    expect(wrapper.emitted('select')).toEqual([['done', 'fixed']])
  })

  it('does not ask again when the issue already has a 해결상태', async () => {
    const wrapper = await mountMenu({ projectId: 'p1', status: 'in_progress', resolution: 'fixed' })
    ;(wrapper.vm as unknown as { choose: (s: string) => void }).choose('done')
    expect(wrapper.emitted('select')).toEqual([['done']])
  })
})
