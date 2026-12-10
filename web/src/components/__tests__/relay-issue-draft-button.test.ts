// @vitest-environment happy-dom
//
// 에이전트로 다듬기 on the issue form itself (RLY-5-106, RLY-5-107): the button sits in the modal
// header when the target can answer, and pressing it shows a proposal without touching the title
// the user typed. The inline form (the side panel's edit) has no header and keeps its own.

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'

import { FakeAgentTransport, capabilitiesWith } from '@/agent/transport/fakeTransport'
import type { ProjectMapping, Runner } from '@/agent/transport/AgentTransport'

const fake = new FakeAgentTransport()
vi.mock('@/agent/transport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agent/transport')>()
  return { ...actual, getAgentTransport: () => fake }
})
vi.mock('@/api/client', () => ({
  get: vi.fn(async (path: string) => (path.startsWith('/manage/tags') ? [] : {})),
  post: vi.fn(async () => ({})),
  patch: vi.fn(async () => ({})),
  put: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  pendingRequests: { value: 0 },
}))

beforeEach(() => {
  // Spies on the shared transport double would otherwise outlive the test that set them.
  vi.restoreAllMocks()
  setActivePinia(createPinia())
  localStorage.clear()
  sessionStorage.clear()
})

async function mountForm(runnerAsk: 'direct' | 'unsupported', inline = false): Promise<VueWrapper> {
  const { i18n } = await import('@/i18n')
  i18n.global.locale.value = 'ko'
  const { useAgentTargetStore } = await import('@/stores/agentTargetStore')
  const { useIssueStore } = await import('@/stores/issueStore')
  const { useOrgStore } = await import('@/stores/orgStore')
  const IssueRegisterModal = (await import('@/components/IssueRegisterModal.vue')).default

  const caps = capabilitiesWith({ runnerAsk })
  fake.caps = caps
  // A loopback target, the one road `runners.ask` travels.
  const { relayTargetId } = await import('@/stores/agentTargetStore')
  const target = useAgentTargetStore()
  target.pairing = { deploymentId: 'http://localhost:3000', deviceId: 'dev_1', pairingId: 'pair_1', loopbackPort: 27411 } as never
  target.selectedId = relayTargetId({ deploymentId: 'http://localhost:3000' })
  target.relayCapabilities = caps
  target.relayReachable = true
  fake.runners = [{ id: 'rnr_claude', kind: 'cli', type: 'claude', name: 'Claude Code', models: [] } as unknown as Runner]
  fake.projectMappings = [{ prefix: 'DEV', orgId: 'org_1', defaultRunnerId: 'rnr_claude' } as ProjectMapping]
  useIssueStore().projects = [{ id: 'p1', prefix: 'DEV', name: '개발', orgIds: ['org_1'] }] as never
  useOrgStore().activeOrgId = 'org_1'

  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] })
  await router.push('/')
  await router.isReady()
  const wrapper = mount(IssueRegisterModal, {
    props: { defaultProjectId: 'p1', inline },
    global: {
      plugins: [i18n, router],
      stubs: { RichEditor: true, AttachmentPicker: true, AssigneeSelect: true, ProjectPicker: true, HeaderFilter: true, DateField: true },
    },
  })
  await new Promise((r) => setTimeout(r, 0))
  return wrapper
}

describe('the issue form', () => {
  it('offers 에이전트로 다듬기 and shows the proposal beside the untouched draft', async () => {
    const wrapper = await mountForm('direct')

    await wrapper.find('input.title-input').setValue('로그인 안됨')
    fake.askAnswer = JSON.stringify({ title: '로그인 버튼 클릭 시 500 오류', description: '1. 로그인 클릭' })
    const button = wrapper.find('[data-test="agent-draft"]')
    expect(button.exists()).toBe(true)
    expect(button.text()).toContain('에이전트로 다듬기')
    // Right of the title it rewrites (IST-52) — not buried above the editor.
    expect(wrapper.find('.ir-title-row [data-test="agent-draft"]').exists()).toBe(true)

    await button.trigger('click')
    // The box opens at once with progress (RLY-5-111); the proposal is what the user waits for.
    for (let i = 0; i < 200 && !wrapper.find('.ir-agent-preview-title').exists(); i++) {
      await new Promise((r) => setTimeout(r, 10))
    }

    const preview = wrapper.find('[data-test="agent-draft-preview"]')
    expect(preview.exists()).toBe(true)
    expect(preview.text()).toContain('로그인 버튼 클릭 시 500 오류')
    expect((wrapper.find('input.title-input').element as HTMLInputElement).value).toBe('로그인 안됨')

    await preview.findAll('button').find((b) => b.text() === '적용')!.trigger('click')
    expect((wrapper.find('input.title-input').element as HTMLInputElement).value).toBe('로그인 버튼 클릭 시 500 오류')
  }, 20_000)

  // RLY-5-111. The box opens the moment a run starts and says where it is, above the title; the
  // icon turns while it does.
  it('opens the box with progress while the runner is still answering, above the title', async () => {
    const wrapper = await mountForm('direct')
    await wrapper.find('input.title-input').setValue('로그인 안됨')
    let answer!: (text: string) => void
    vi.spyOn(fake, 'askRunner').mockImplementation(() => new Promise<string>((resolve) => (answer = resolve)))

    await wrapper.find('[data-test="agent-draft"]').trigger('click')
    for (let i = 0; i < 200 && !wrapper.find('[data-test="agent-draft-status"]').text().includes('다듬는 중'); i++) {
      await new Promise((r) => setTimeout(r, 10))
    }

    const box = wrapper.find('[data-test="agent-draft-preview"]')
    expect(box.exists()).toBe(true)
    expect(box.find('[data-test="agent-draft-status"]').text()).toContain('에이전트가 다듬는 중')
    expect(box.find('.ir-agent-spin').exists()).toBe(true)
    expect(wrapper.find('[data-test="agent-draft"] svg').classes()).toContain('ir-agent-spin')
    // Nothing to apply yet.
    expect(box.findAll('button').some((b) => b.text() === '적용')).toBe(false)
    const title = wrapper.find('input.title-input').element
    expect(box.element.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    answer(JSON.stringify({ title: '로그인 버튼 클릭 시 500 오류', description: '1. 로그인 클릭' }))
    for (let i = 0; i < 200 && wrapper.find('[data-test="agent-draft-status"]').exists(); i++) {
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(wrapper.find('[data-test="agent-draft-status"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="agent-draft-preview"]').text()).toContain('로그인 버튼 클릭 시 500 오류')
  }, 20_000)

  // RLY-5-109. The warning opens the form, above the title — the button is in the header, and a
  // message tucked under the title was out of sight of it.
  it('puts the warning at the very top of the form', async () => {
    const wrapper = await mountForm('direct')
    fake.projectMappings = []

    await wrapper.find('input.title-input').setValue('로그인 안됨')
    await wrapper.find('[data-test="agent-draft"]').trigger('click')
    for (let i = 0; i < 200 && !wrapper.find('[data-test="agent-draft-error"]').exists(); i++) {
      await new Promise((r) => setTimeout(r, 10))
    }

    const warning = wrapper.find('[data-test="agent-draft-error"]')
    expect(warning.exists()).toBe(true)
    // First thing in the form body: before the title, before anything else that is drawn.
    const body = wrapper.find('.ir-body').element
    const firstDrawn = Array.from(body.children).find((el) => (el as HTMLElement).style.display !== 'none')
    expect(firstDrawn).toBe(warning.element)
    const title = wrapper.find('input.title-input').element
    expect(warning.element.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  }, 20_000)

  it('keeps the button on the inline form, which has no header', async () => {
    const wrapper = await mountForm('direct', true)

    expect(wrapper.find('.modal-header').exists()).toBe(false)
    expect(wrapper.find('[data-test="agent-draft"]').exists()).toBe(true)
  }, 20_000)

  it('has no such button where the target cannot answer', async () => {
    // The negative control: the desktop shell, or an app without `runners.ask`.
    const wrapper = await mountForm('unsupported')

    expect(wrapper.find('[data-test="agent-draft"]').exists()).toBe(false)
  }, 20_000)
})

// RLY-5-107. The 수정창 is the detail modal with the inline form inside it: the form has no header
// of its own, so the button belongs to the window's header — and the form must not draw a second.
describe('the edit window', () => {
  async function mountDetail(): Promise<VueWrapper> {
    const { i18n } = await import('@/i18n')
    i18n.global.locale.value = 'ko'
    const { useAgentTargetStore, relayTargetId } = await import('@/stores/agentTargetStore')
    const { useIssueStore } = await import('@/stores/issueStore')
    const { useAuthStore } = await import('@/stores/authStore')
    const IssueDetailModal = (await import('@/components/IssueDetailModal.vue')).default

    const caps = capabilitiesWith({ runnerAsk: 'direct' })
    fake.caps = caps
    const target = useAgentTargetStore()
    target.pairing = { deploymentId: 'http://localhost:3000', deviceId: 'dev_1', pairingId: 'pair_1', loopbackPort: 27411 } as never
    target.selectedId = relayTargetId({ deploymentId: 'http://localhost:3000' })
    target.relayCapabilities = caps
    target.relayReachable = true
    useIssueStore().projects = [{ id: 'p1', prefix: 'DEV', name: '개발', orgIds: ['org_1'] }] as never
    useAuthStore().currentUser = { userId: 'u1', name: '나', userRole: 'master' } as never

    const issue = {
      id: 'i1', code: 'DEV-1', title: '로그인 안됨', description: '<p>눌러도 안됨</p>', projectId: 'p1',
      type: 'bug', priority: 'medium', status: 'backlog', progress: 0, assigneeIds: [], tags: [], attachments: [],
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] })
    await router.push('/')
    await router.isReady()
    const wrapper = mount(IssueDetailModal, {
      props: { issue: issue as never, startInEdit: true },
      global: {
        plugins: [i18n, router],
        stubs: { RichEditor: true, AttachmentPicker: true, AssigneeSelect: true, ProjectPicker: true, HeaderFilter: true, DateField: true, ImageLightbox: true, MentionDropdown: true },
      },
    })
    for (let i = 0; i < 200 && !wrapper.find('.ir-form').exists(); i++) {
      await new Promise((r) => setTimeout(r, 10))
    }
    return wrapper
  }

  it('draws the button in its header, and the form inside draws none', async () => {
    const wrapper = await mountDetail()

    const header = wrapper.find('.modal-header [data-test="agent-draft"]')
    expect(header.exists()).toBe(true)
    expect(header.text()).toContain('에이전트로 다듬기')
    // Exactly one on screen: the form below is told the host has it.
    expect(wrapper.findAll('[data-test="agent-draft"]')).toHaveLength(1)
  }, 20_000)
})
