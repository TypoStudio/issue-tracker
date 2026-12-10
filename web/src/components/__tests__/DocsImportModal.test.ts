// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { createI18n } from 'vue-i18n'
import ko from '@/i18n/locales/ko.json'

const m = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn(), alert: vi.fn() }))
vi.mock('@/api/client', () => ({ post: m.post, get: m.get }))
vi.mock('@/stores/dialogStore', () => ({ useDialog: () => ({ alert: m.alert }) }))
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ currentUser: { userId: 'me@t.example', name: '나' } }) }))
vi.mock('@/stores/issueStore', () => ({
  useIssueStore: () => ({
    teams: [{ id: 't1', name: '개발팀' }],
    projects: [{ id: 'p1', name: '프로젝트' }, { id: 'c', name: 'CRM', template: 'crm' }],
    assignees: [{ id: 'kim@t.example', name: '김', email: 'kim@t.example', active: true, actorType: 'human' }],
  }),
}))

import DocsImportModal from '@/components/DocsImportModal.vue'
import { buildItkDocsArchive } from '@/utils/itkArchive'

const BaseModal = defineComponent({ template: '<div><slot /><slot name="footer" :close="() => $emit(\'close\')" /></div>', emits: ['close'] })
const doc = (ref: string, over = {}) => ({ ref, parentRef: null, code: 'ORG-1', order: 0, visibility: 'org', title: `비밀 ${ref}`, bodyHtml: '', attachments: [], reactions: [], tags: [], createdBy: 'p3', ...over })
const fileOf = (docs: any[] = [doc('a')]) => new File([buildItkDocsArchive({ manifest: { format: 'itk', formatVersion: 1, kind: 'docs', exportId: 'e-1', exportedBy: 'p1', chunks: 1, source: { orgName: '원본' }, files: [] }, space: { kind: 'org' }, people: [{ ref: 'p1', name: '내보낸', email: 'x@s.example' }, { ref: 'p3', name: '홍길동', email: 'gone@s.example' }], chunks: [{ docs, versions: [], comments: [] }] } as any, new Map())], 'd.itk')
const context = (over: Record<string, any> = {}) => ({ target: { spaceId: 'org', kind: 'org', name: '', isPublic: false, confidential: false, maxFileBytes: 1024, widens: false, ...over.target }, duplicates: over.duplicates || [], resume: over.resume || null })
const job = { token: 't', projectId: 'org', nextSeq: 1, totalSeq: 1, phases: { releaseSteps: 0, chunks: 0, links: 0, docChunks: 1 } }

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
  const w = mount(DocsImportModal, { props: { initialSpaceId: 'org' }, global: { plugins: [createI18n({ legacy: false, locale: 'ko', messages: { ko } as any })], stubs: { BaseModal } } })
  const input = w.find('input[type=file]')
  Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
  await input.trigger('change')
  await vi.waitFor(async () => { await flushPromises(); expect(w.find('[data-test=file-summary]').exists() || m.alert.mock.calls.length > 0).toBe(true) })
  await flushPromises()
  return w
}
const start = (w: Awaited<ReturnType<typeof open>>) => w.find('[data-test=start]')
const beginBody = () => m.post.mock.calls.find((c) => String(c[0]).endsWith('/begin'))![1]

beforeEach(() => { m.post.mockReset(); m.alert.mockClear(); vi.stubGlobal('fetch', vi.fn(async () => new Response(''))) })

describe('DocsImportModal', () => {
  it('reads the file here and asks the server only about the target', async () => {
    server()
    const w = await open()
    expect(w.text()).toContain('문서 1건')
    expect(m.post.mock.calls.map((c) => String(c[0]).split('/').pop())).toEqual(['context'])
    expect(JSON.stringify(m.post.mock.calls[0]![1])).not.toMatch(/비밀|홍길동/)
  })

  it('shows a validation error without contacting the server', async () => {
    server()
    const w = await open(fileOf([doc('b', { parentRef: 'a' }), doc('a')]))
    expect(w.find('[data-test=validation-error]').exists()).toBe(true)
    expect(m.post).not.toHaveBeenCalled()
  })

  it('offers org and project spaces but not CRM', async () => {
    server()
    const w = await open()
    const names = w.find('[data-test=space]').findAll('option').map((o) => o.text())
    expect(names).toEqual(['조직 문서', '프로젝트'])
  })

  it('defaults team documents to private and sends the choice', async () => {
    server()
    const w = await open(fileOf([doc('a', { visibility: 'team' })]))
    expect((w.find('[data-test=vis-team]').element as HTMLSelectElement).value).toBe('private')
    await w.find('[data-test=vis-team]').setValue('t1')
    await start(w).trigger('click')
    await flushPromises()
    expect(beginBody().visibility.team).toEqual({ mode: 'team', teamIds: ['t1'] })
  })

  it('offers no wider choice for team documents', async () => {
    server()
    const w = await open(fileOf([doc('a', { visibility: 'team' })]))
    expect(w.find('[data-test=vis-team]').findAll('option').map((o) => o.attributes('value'))).toEqual(['private', 't1'])
  })

  it('asks before widening, and refuses a public target', async () => {
    server(context({ target: { widens: true } }))
    const w = await open()
    expect(start(w).attributes('disabled')).toBeDefined()
    await w.find('[data-test=widen] input').setValue(true)
    expect(start(w).attributes('disabled')).toBeUndefined()
    await start(w).trigger('click')
    await flushPromises()
    expect(beginBody().confirmWiden).toBe(true)

    m.post.mockReset()
    server(context({ target: { isPublic: true } }))
    const pub = await open()
    expect(pub.find('[data-test=target-problem]').exists()).toBe(true)
    expect(start(pub).attributes('disabled')).toBeDefined()
  })

  it('needs confirmation for a file imported before', async () => {
    server(context({ duplicates: [{ visible: true, projectName: 'org' }] }))
    const w = await open()
    expect(start(w).attributes('disabled')).toBeDefined()
  })

  it('sends the personal-data mode and only the mapping', async () => {
    server()
    const w = await open()
    const radios = w.find('[data-test=personal-data]').findAll('input')
    await radios[2]!.setValue(true)
    await start(w).trigger('click')
    await flushPromises()
    expect(beginBody().personalData).toBe('anonymize')
    expect(beginBody().mapping).toEqual({ users: { p3: '' } })
  })

  it('offers to continue or undo a run that failed', async () => {
    server(context(), () => { throw new Error('끊김') })
    const w = await open()
    await start(w).trigger('click')
    await flushPromises()
    expect(w.find('[data-test=run-error]').text()).toContain('끊김')
    await w.find('[data-test=abort]').trigger('click')
    await flushPromises()
    expect(m.post.mock.calls.some((c) => String(c[0]).endsWith('/abort'))).toBe(true)
    expect(w.emitted('close')).toBeTruthy()
  })

  it('finishes and reports where it went', async () => {
    server()
    const w = await open()
    await start(w).trigger('click')
    await flushPromises()
    expect(w.emitted('imported')![0]).toEqual(['org'])
  })
})
