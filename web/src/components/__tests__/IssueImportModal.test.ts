// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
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
    assignees: [
      { id: 'me@t.example', name: '나', email: 'me@t.example', active: true, actorType: 'human' },
      { id: 'kim@t.example', name: '김', email: 'kim@t.example', active: true, actorType: 'human' },
      { id: 'left@t.example', name: '탈퇴', email: 'gone@s.example', active: false, withdrawn: true, actorType: 'human' },
    ],
  }),
}))

import IssueImportModal from '@/components/IssueImportModal.vue'
import { buildItkArchive } from '@/utils/itkArchive'

const BaseModal = defineComponent({ template: '<div><slot :close="() => $emit(\'close\')" /><slot name="footer" :close="() => $emit(\'close\')" /></div>', emits: ['close'] })

const manifest = { format: 'itk', formatVersion: 1, kind: 'issue', exportId: 'e-1', exportedBy: 'p1', root: 'i1', source: { orgName: '원본' }, files: [{ id: 'f1', path: 'files/f1/a.txt', name: 'a.txt', size: 5, contentType: 'text/plain', role: 'attachment' }] }
const people = [{ ref: 'p1', name: '내보낸', email: 'x@s.example' }, { ref: 'p2', name: '김', email: 'kim@t.example' }, { ref: 'p3', name: '홍길동', email: 'gone@s.example' }]
const issues = [{ ref: 'i1', code: 'S-1', title: '비밀 제목', type: 'task', status: 'weird', priority: 'high', reporter: 'p3', assignees: ['p2'], watchers: [], attachments: [{ file: 'f1' }], comments: [{ ref: 'c1', author: 'p1', content: '비밀 댓글' }], links: [] }]

function fileOf(over: Record<string, unknown> = {}) {
  const zip = buildItkArchive({ manifest: { ...manifest, ...over }, issues, people } as any, new Map([['f1', new TextEncoder().encode('hello')]]))
  return new File([zip], 'a.itk')
}

const context = {
  project: { id: 'p', name: 'P', maxFileBytes: 1024 },
  options: { status: [{ key: 'backlog', label: '백로그' }], type: [{ key: 'task', label: '작업' }], priority: [{ key: 'high', label: '높음' }], resolution: [], customField: [] },
  duplicates: [] as any[],
}

function server(ctx = context) {
  m.post.mockImplementation(async (path: string) => {
    if (path.endsWith('/context')) return ctx
    if (path.endsWith('/preview')) return { token: 't', skippedFiles: [] }
    if (path.endsWith('/prepare')) return { uploads: [{ fileId: 'f1', url: 'https://s3/put', contentType: 'text/plain' }] }
    return { root: { code: 'T-1' } }
  })
}

async function open(file = fileOf()) {
  const i18n = createI18n({ legacy: false, locale: 'ko', messages: { ko } as any })
  const w = mount(IssueImportModal, { props: { projectId: 'p' }, global: { plugins: [i18n], stubs: { BaseModal } } })
  const input = w.find('input[type=file]')
  Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
  await input.trigger('change')
  await vi.waitFor(async () => { await flushPromises(); expect(w.find('[data-test=file-summary]').exists() || m.alert.mock.calls.length > 0).toBe(true) })
  await flushPromises()
  return w
}
const primary = (w: Awaited<ReturnType<typeof open>>) => w.findAll('button').find((b) => b.classes('btn-primary'))!
const postedPaths = () => m.post.mock.calls.map((c) => String(c[0]).split('/').pop())

let put: ReturnType<typeof vi.fn>
beforeEach(() => { m.post.mockReset(); m.alert.mockClear(); put = vi.fn(async () => new Response('')); vi.stubGlobal('fetch', put) })

describe('IssueImportModal', () => {
  it('shows the file from local reading, sending only the project and export id', async () => {
    server()
    const w = await open()
    const text = w.text()
    for (const part of ['S-1', '비밀 제목', 'a.txt', '홍길동', '원본']) expect(text).toContain(part)
    expect(postedPaths()).toEqual(['context'])
    expect(m.post.mock.calls[0]![1]).toEqual({ projectId: 'p', exportId: 'e-1' })
    expect(put).not.toHaveBeenCalled()
  })

  it('shows a validation error and contacts no server at all', async () => {
    server()
    const w = await open(fileOf({ kind: 'documents' }))
    expect(w.find('[data-test=validation-error]').text()).toContain('documents')
    expect(m.post).not.toHaveBeenCalled()
    expect(primary(w).attributes('disabled')).toBeDefined()
  })

  it('preselects the suggestions visibly, and never a withdrawn member', async () => {
    server()
    const w = await open()
    const selects = w.findAll('select')
    expect((selects[0]!.element as HTMLSelectElement).value).toBe('me@t.example')
    expect((selects[1]!.element as HTMLSelectElement).value).toBe('kim@t.example')
    expect((selects[2]!.element as HTMLSelectElement).value).toBe('')
    expect(w.findAll('[data-test=suggested-by]')).toHaveLength(2)
  })

  it('sends the content only on confirm, with what was confirmed', async () => {
    server()
    const w = await open()
    await primary(w).trigger('click')
    await flushPromises()
    await vi.waitFor(() => expect(w.emitted('imported')).toBeTruthy())
    expect(postedPaths()).toEqual(['context', 'preview', 'prepare', 'commit'])
    expect(put).toHaveBeenCalledTimes(1)
    const body = m.post.mock.calls[3]![1]
    expect(body.mapping.users).toEqual({ p1: 'me@t.example', p2: 'kim@t.example', p3: '' })
    expect(body.mapping.status).toEqual({ weird: 'backlog' })
    expect(body.personalData).toBe('name_only')
  })

  it('offers the three personal-data choices and sends the one picked', async () => {
    server()
    const w = await open()
    expect(w.find('[data-test=personal-data]').findAll('input[type=radio]')).toHaveLength(3)
    await w.find('input[value=anonymize]').setValue(true)
    await primary(w).trigger('click')
    await vi.waitFor(() => expect(w.emitted('imported')).toBeTruthy())
    expect(m.post.mock.calls[3]![1].personalData).toBe('anonymize')
  })

  it('hides the choice once nobody is left unmapped', async () => {
    server()
    const w = await open()
    await w.findAll('select')[2]!.setValue('kim@t.example')
    expect(w.find('[data-test=personal-data]').exists()).toBe(false)
  })

  it('requires confirmation for a file imported before', async () => {
    server({ ...context, duplicates: [{ visible: true, code: 'T-9', projectName: 'P' }] })
    const w = await open()
    expect(w.text()).toContain('T-9')
    expect(primary(w).attributes('disabled')).toBeDefined()
    await w.findAll('input[type=checkbox]')[0]!.setValue(true)
    expect(primary(w).attributes('disabled')).toBeUndefined()
    await primary(w).trigger('click')
    await vi.waitFor(() => expect(w.emitted('imported')).toBeTruthy())
    expect(m.post.mock.calls[3]![1].confirmDuplicate).toBe(true)
  })

  it('reports a failed import with what it left behind and stays open', async () => {
    m.post.mockImplementation(async (path: string) => {
      if (path.endsWith('/context')) return context
      if (path.endsWith('/preview')) return { token: 't', skippedFiles: [] }
      if (path.endsWith('/prepare')) return { uploads: [{ fileId: 'f1', url: 'u', contentType: 'text/plain' }] }
      throw Object.assign(new Error('실패했습니다'), { data: { leftover: ['T-1'], filesRemoved: false } })
    })
    const w = await open()
    await primary(w).trigger('click')
    await vi.waitFor(() => expect(m.alert).toHaveBeenCalled())
    const message = m.alert.mock.calls[0]![0].message
    expect(message).toContain('T-1')
    expect(message).toContain('첨부')
    expect(w.emitted('imported')).toBeFalsy()
  })

  it('refuses a file that is not a zip without contacting the server', async () => {
    server()
    await open(new File(['nope'], 'x.itk'))
    expect(m.alert).toHaveBeenCalled()
    expect(m.post).not.toHaveBeenCalled()
  })
})
