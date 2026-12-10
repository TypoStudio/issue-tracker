// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import ko from '@/i18n/locales/ko.json'

const m = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn(), alert: vi.fn(), master: { value: true } }))
vi.mock('@/api/client', () => ({ post: m.post, get: m.get }))
vi.mock('@/stores/dialogStore', () => ({ useDialog: () => ({ alert: m.alert }) }))
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ isMaster: m.master.value, currentUser: { userId: 'me@t.example', name: '나' } }) }))
vi.mock('@/stores/issueStore', () => ({
  useIssueStore: () => ({
    teams: [{ id: 't1', name: '개발팀' }],
    projects: [{ id: 'e', name: '빈 프로젝트', prefix: 'EMP' }, { id: 'c', name: 'CRM', prefix: 'CR', template: 'crm' }],
    assignees: [{ id: 'kim@t.example', name: '김', email: 'kim@t.example', active: true, actorType: 'human' }],
  }),
}))

import ProjectImportModal from '@/components/ProjectImportModal.vue'
import { buildItkProjectArchive } from '@/utils/itkArchive'

const BaseModal = defineComponent({ template: '<div><slot :close="() => $emit(\'close\')" /><slot name="footer" :close="() => $emit(\'close\')" /></div>', emits: ['close'] })

const payload = (over: Record<string, any> = {}) => ({
  manifest: { format: 'itk', formatVersion: 1, kind: 'project', exportId: 'e-1', exportedBy: 'p1', chunks: 1, source: { orgName: '원본' }, files: [], ...over },
  project: { name: '원본 프로젝트', prefix: 'SRC', maxFileSizeMb: 3 },
  releases: [],
  people: [{ ref: 'p1', name: '내보낸', email: 'x@s.example' }, { ref: 'p3', name: '홍길동', email: 'gone@s.example' }],
  chunks: [[{ ref: 'i1', parentRef: null, code: 'SRC-1', title: '비밀 제목', status: 'backlog', type: 'task', reporter: 'p3', assignees: [], watchers: [], attachments: [], comments: [], links: [] }]],
})
const fileOf = (p = payload()) => new File([buildItkProjectArchive(p as any, new Map())], 'p.itk')

const context = (over: Record<string, any> = {}) => ({
  target: { mode: 'new', projectId: null, name: '원본 프로젝트', prefix: 'SRC', prefixValid: true, nameValid: true, prefixTaken: false, nameTaken: false, empty: true, maxFileBytes: 1024 },
  options: { status: [{ key: 'backlog', label: 'B' }], type: [{ key: 'task', label: 'T' }], priority: [], resolution: [], customField: [] },
  duplicates: [], resume: null, ...over,
})
const job = { token: 't', projectId: 'pid', nextSeq: 1, totalSeq: 1, phases: { releaseSteps: 0, chunks: 1, links: 0 } }

function server(ctx = context(), chunk: () => any = () => ({ done: true })) {
  m.post.mockImplementation(async (path: string) => {
    if (path.endsWith('/context')) return ctx
    if (path.endsWith('/begin') || path.endsWith('/resume')) return job
    if (path.endsWith('/chunk')) return chunk()
    if (path.endsWith('/abort')) return { done: true }
    return {}
  })
}

async function open(file = fileOf()) {
  const i18n = createI18n({ legacy: false, locale: 'ko', messages: { ko } as any })
  const w = mount(ProjectImportModal, { global: { plugins: [i18n], stubs: { BaseModal } } })
  const input = w.find('input[type=file]')
  Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
  await input.trigger('change')
  await vi.waitFor(async () => { await flushPromises(); expect(w.find('[data-test=file-summary]').exists() || m.alert.mock.calls.length > 0).toBe(true) })
  await flushPromises()
  const access = w.find('[data-test=access]')
  if (access.exists()) await access.setValue('__org__')
  return w
}
const start = (w: Awaited<ReturnType<typeof open>>) => w.find('[data-test=start]')
const posted = () => m.post.mock.calls.map((c) => String(c[0]).split('/').pop())

beforeEach(() => { m.post.mockReset(); m.alert.mockClear(); m.master.value = true; vi.stubGlobal('fetch', vi.fn(async () => new Response(''))) })

describe('ProjectImportModal', () => {
  it('shows the file from local reading and says what is not included', async () => {
    server()
    const w = await open()
    expect(w.text()).toContain('원본 프로젝트')
    expect(w.find('[data-test=not-included]').text()).toContain('웹훅')
    expect(posted()).toEqual(['context'])
    expect(JSON.stringify(m.post.mock.calls[0]![1])).not.toMatch(/비밀/)
  })

  it('shows a validation error without contacting the server', async () => {
    server()
    const p = payload()
    p.chunks[0]![0]!.reporter = 'p99'
    const w = await open(fileOf(p))
    expect(w.find('[data-test=validation-error]').exists()).toBe(true)
    expect(m.post).not.toHaveBeenCalled()
    expect(start(w).attributes('disabled')).toBeDefined()
  })

  it('pre-fills the target from the file, and the taken prefix blocks start', async () => {
    server(context({ target: { ...context().target, prefixTaken: true } }))
    const w = await open()
    expect((w.find('[data-test=new-prefix]').element as HTMLInputElement).value).toBe('SRC')
    expect(w.find('[data-test=target-problem]').text()).toContain('접두어')
    expect(start(w).attributes('disabled')).toBeDefined()
  })

  it('offers only an existing project to someone who cannot create one, and hides CRM', async () => {
    m.master.value = false
    server(context({ target: { mode: 'existing', projectId: 'e', name: '빈', prefix: 'EMP', empty: false, maxFileBytes: 1 } }))
    const w = await open()
    expect(w.find('input[value=new]').exists()).toBe(false)
    const select = w.find('[data-test=existing]')
    expect(select.findAll('option').map((o) => o.text())).not.toContain('CRM (CR)')
    await select.setValue('e')
    await new Promise((r) => setTimeout(r, 350))
    await flushPromises()
    expect(w.find('[data-test=target-problem]').text()).toContain('이슈가 있는')
  })

  it('sends everything only on confirm, with the personal-data choice', async () => {
    server()
    const w = await open()
    await w.find('input[value=anonymize]').setValue(true)
    await start(w).trigger('click')
    await vi.waitFor(() => expect(w.emitted('imported')).toBeTruthy())
    expect(posted()).toEqual(['context', 'begin', 'chunk', 'finish'])
    const begin = m.post.mock.calls[1]![1]
    expect(begin.personalData).toBe('anonymize')
    expect(begin.target).toEqual({ mode: 'new', name: '원본 프로젝트', prefix: 'SRC', orgWide: true })
    expect(begin.mapping.users).toEqual({ p3: '' })
  })

  it('needs a team or the org-wide choice for a new project, and states what org-wide means', async () => {
    server()
    const w = await open()
    expect(w.find('[data-test=org-wide-hint]').text()).toContain('모든 멤버')
    await w.find('[data-test=access]').setValue('')
    expect(start(w).attributes('disabled')).toBeDefined()
    await w.find('[data-test=access]').setValue('t1')
    expect(start(w).attributes('disabled')).toBeUndefined()
    await start(w).trigger('click')
    await flushPromises()
    expect(m.post.mock.calls.find((c) => String(c[0]).endsWith('/begin'))![1].target).toEqual({ mode: 'new', name: '원본 프로젝트', prefix: 'SRC', teamId: 't1' })
  })

  it('asks before moving a confidential project into one that is not', async () => {
    const p = payload()
    ;(p.project as any).confidential = true
    server(context({ target: { mode: 'existing', projectId: 'e', name: 'E', prefix: 'EMP', empty: true, maxFileBytes: 1024, confidential: false, isPublic: false } }))
    m.master.value = false
    const w = await open(fileOf(p as any))
    await w.find('[data-test=existing]').setValue('e')
    await vi.waitFor(async () => { await flushPromises(); expect(w.find('[data-test=widen]').exists()).toBe(true) }, { timeout: 2000 })
    expect(start(w).attributes('disabled')).toBeDefined()
    await w.find('[data-test=widen] input').setValue(true)
    expect(start(w).attributes('disabled')).toBeUndefined()
    await start(w).trigger('click')
    await flushPromises()
    expect(m.post.mock.calls.find((c) => String(c[0]).endsWith('/begin'))![1].confirmWiden).toBe(true)
  })

  it('names a public target as the problem', async () => {
    server(context({ target: { mode: 'existing', projectId: 'e', name: 'E', prefix: 'EMP', empty: true, maxFileBytes: 1024, confidential: true, isPublic: true } }))
    m.master.value = false
    const w = await open()
    await w.find('[data-test=existing]').setValue('e')
    await vi.waitFor(async () => { await flushPromises(); expect(w.find('[data-test=target-problem]').text()).toContain('공개 프로젝트') }, { timeout: 2000 })
    expect(start(w).attributes('disabled')).toBeDefined()
  })

  it('says so when undoing kept a project someone else was using', async () => {
    server()
    m.post.mockImplementation(async (path: string) => {
      if (path.endsWith('/context')) return context()
      if (path.endsWith('/begin')) return job
      if (path.endsWith('/chunk')) throw new Error('down')
      if (path.endsWith('/abort')) return { done: true, keptProject: true }
      return {}
    })
    const w = await open()
    await start(w).trigger('click')
    await flushPromises()
    await w.find('[data-test=abort]').trigger('click')
    await flushPromises()
    expect(m.alert.mock.calls.at(-1)![0].message).toContain('남겨 두고')
  })

  it('offers to continue or undo a run that failed', async () => {
    server(context(), () => { throw new Error('연결 끊김') })
    const w = await open()
    await start(w).trigger('click')
    await vi.waitFor(() => expect(w.find('[data-test=run-error]').exists()).toBe(true))
    expect(w.find('[data-test=run-error]').text()).toContain('연결 끊김')
    expect(w.find('[data-test=abort]').exists()).toBe(true)
    m.post.mockClear()
    await w.find('[data-test=abort]').trigger('click')
    await vi.waitFor(() => expect(w.emitted('close')).toBeTruthy())
    expect(posted()).toEqual(['abort'])
  })

  it('continues from the server position when a retry follows a failure', async () => {
    let fail = true
    server(context(), () => { if (fail) throw new Error('끊김'); return { done: true } })
    const w = await open()
    await start(w).trigger('click')
    await vi.waitFor(() => expect(w.find('[data-test=run-error]').exists()).toBe(true))
    fail = false
    m.post.mockClear()
    await start(w).trigger('click')
    await vi.waitFor(() => expect(w.emitted('imported')).toBeTruthy())
    expect(posted()).toEqual(['resume', 'chunk', 'finish'])
  })

  it('shows a stopped import and lets it be resumed', async () => {
    server(context({ resume: { nextSeq: 2, totalSeq: 5, projectId: 'pid' } }))
    const w = await open()
    expect(w.find('[data-test=resume]').text()).toContain('1/5')
    expect(w.find('[data-test=target]').exists()).toBe(false)
    await start(w).trigger('click')
    await vi.waitFor(() => expect(w.emitted('imported')).toBeTruthy())
    expect(posted()).toEqual(['context', 'resume', 'chunk', 'finish'])
  })

  it('requires confirmation for a project imported before', async () => {
    server(context({ duplicates: [{ visible: true, projectName: '이전' }] }))
    const w = await open()
    expect(w.text()).toContain('이전')
    expect(start(w).attributes('disabled')).toBeDefined()
    await w.findAll('input[type=checkbox]')[0]!.setValue(true)
    await nextTick()
    expect(start(w).attributes('disabled')).toBeUndefined()
  })
})

describe('ProjectImportModal with a CRM file', () => {
  const crmPayload = () => {
    const p: any = payload()
    p.project.template = 'crm'
    p.crm = { accounts: [{ ref: 'a1', name: '에이컴퍼니', contacts: [{ ref: 'k1', name: '김담당', phones: ['010-1'], email: '' }] }, { ref: 'a2', name: '비컴퍼니', contacts: [] }] }
    p.chunks[0][0].accountRef = 'a1'
    return p
  }

  it('offers only CRM projects, and matches companies by name with a choice', async () => {
    m.master.value = false
    server(context({ target: { mode: 'existing', projectId: 'c', name: 'CRM', prefix: 'CR', empty: true, maxFileBytes: 1024 }, accounts: [{ id: 'old', name: '에이컴퍼니' }, { id: 'x', name: '다른회사' }] }))
    const w = await open(fileOf(crmPayload()))
    expect(w.find('[data-test=crm-summary]').text()).toContain('고객사 2곳')
    expect(w.find('[data-test=existing]').findAll('option').map((o) => o.text())).toContain('CRM (CR)')
    expect(w.find('[data-test=existing]').findAll('option').map((o) => o.text())).not.toContain('빈 프로젝트 (EMP)')
    await w.find('[data-test=existing]').setValue('c')
    await new Promise((r) => setTimeout(r, 350))
    await flushPromises()
    expect(m.post.mock.calls[0]![1].sourceTemplate).toBe('crm')
    const a1 = w.find('[data-test=account-a1]')
    expect((a1.element as HTMLSelectElement).value).toBe('old')
    expect(a1.findAll('option').map((o) => o.attributes('value'))).not.toContain('')
    const a2 = w.find('[data-test=account-a2]')
    expect((a2.element as HTMLSelectElement).value).toBe('')
    await a2.setValue('x')
    await start(w).trigger('click')
    await flushPromises()
    const begin = m.post.mock.calls.find((c) => String(c[0]).endsWith('/begin'))![1]
    expect(begin.mapping.accounts).toEqual({ a1: 'old', a2: 'x' })
    expect(begin.payload.crm.accounts).toHaveLength(2)
  })
})
