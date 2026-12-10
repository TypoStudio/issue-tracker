// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { createI18n } from 'vue-i18n'
import ko from '@/i18n/locales/ko.json'

const m = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn(), alert: vi.fn(), confirm: vi.fn() }))
vi.mock('@/api/client', () => ({ post: m.post, get: m.get }))
vi.mock('@/stores/dialogStore', () => ({ useDialog: () => ({ alert: m.alert, confirm: m.confirm }) }))
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ isMaster: true, currentUser: { userId: 'me@t.example', name: '나' } }) }))

import OrgImportModal from '@/components/OrgImportModal.vue'
import { buildItkProjectArchive } from '@/utils/itkArchive'
import { CREATE_ARCHIVED } from '@/utils/itkOrg'
import { crc32, zipStoreBlob } from '@/utils/zipStore'

const BaseModal = defineComponent({ template: '<div><slot :close="() => $emit(\'close\')" /><slot name="footer" :close="() => $emit(\'close\')" /></div>', emits: ['close'] })
const enc = new TextEncoder()
const entry = (name: string, body: string | Uint8Array) => { const bytes = typeof body === 'string' ? enc.encode(body) : body; return { name, blob: new Blob([bytes as Uint8Array<ArrayBuffer>]), crc: crc32(bytes) } }

function orgFile() {
  const part = buildItkProjectArchive({
    manifest: { format: 'itk', formatVersion: 1, kind: 'project', exportId: 'part-1', exportedBy: 'u1', chunks: 1, source: {}, files: [] },
    project: { name: '웹', prefix: 'WEB' }, releases: [], people: [{ ref: 'u1', name: '내보낸', email: 'x@s.example' }],
    chunks: [[{ ref: 'i1', parentRef: null, code: 'WEB-1', title: '비밀 제목', status: 'backlog', assignees: [], watchers: [], attachments: [], comments: [], links: [] }]],
  }, new Map())
  const manifest = { format: 'itk', formatVersion: 1, kind: 'org', exportId: 'ex-1', exportedBy: 'u1', source: { orgName: '원본 조직' }, files: [], parts: [{ key: 'p1', kind: 'project', size: part.length }] }
  const org = {
    users: [{ ref: 'u1', name: '내보낸', email: 'x@s.example' }, { ref: 'u2', name: '홍길동', email: 'hong@s.example' }],
    teams: [{ ref: 't1', name: '개발' }],
    config: {},
    projects: [{ key: 'k1', part: 'p1', name: '웹', prefix: 'WEB', teamRef: 't1' }, { key: 'k2', part: null, name: '빈', prefix: 'EMP' }],
  }
  return new File([zipStoreBlob([entry('manifest.json', JSON.stringify(manifest)), entry('data/org.json', JSON.stringify(org)), entry('parts/p1.itk', part)])], 'org.itk')
}

const context = (over: Record<string, any> = {}) => ({
  members: [], teams: [{ id: 'team-dev', name: '개발' }], projects: [{ name: '웹', prefix: 'WEB' }],
  config: { statuses: [], types: [], resolutions: [], customFields: [], taxonomies: [] }, duplicates: [], resume: null, ...over,
})
const handle = () => ({ token: 'tok', userMap: { u1: 'me@t.example', u2: 'hong@s.example' }, teamMap: { t1: 'team-dev' }, parts: { k1: { kind: 'project', status: 'pending' }, k2: { kind: 'empty', status: 'pending' } } })

function server(ctx = context()) {
  const h = handle()
  let partFinished = false
  m.post.mockImplementation(async (path: string, body: any) => {
    if (path === '/manage/transfer/org/context') return ctx
    if (path === '/manage/transfer/org/begin') return { done: true, ...h }
    if (path === '/manage/transfer/org/part') {
      const marked = body.key === 'k2' || (body.key === 'k1' && partFinished)
      if (marked) (h.parts as any)[body.key].status = 'done'
      return { marked, parts: h.parts }
    }
    if (path === '/manage/transfer/projects/context') return { target: { mode: 'new', empty: true, maxFileBytes: 1e9 }, options: { status: [{ key: 'backlog' }], type: [], priority: [], resolution: [], customField: [] }, duplicates: [], resume: null }
    if (path === '/manage/transfer/projects/begin') return { token: 'job', projectId: 'np', nextSeq: 1, totalSeq: 1, phases: { releaseSteps: 0, chunks: 1, links: 0 } }
    if (path === '/manage/transfer/projects/finish') { partFinished = true; return { done: true } }
    if (path === '/manage/transfer/org/project') return { projectId: 'empty-1' }
    return { done: true }
  })
}

async function open() {
  const i18n = createI18n({ legacy: false, locale: 'ko', messages: { ko } as any })
  const w = mount(OrgImportModal, { global: { plugins: [i18n], stubs: { BaseModal } } })
  const input = w.find('input[type=file]')
  Object.defineProperty(input.element, 'files', { value: [orgFile()], configurable: true })
  await input.trigger('change')
  await vi.waitFor(async () => { await flushPromises(); expect(w.find('[data-test=people]').exists() || w.find('[data-test=resume]').exists() || m.alert.mock.calls.length > 0).toBe(true) })
  return w
}
const posted = () => m.post.mock.calls.map((c) => String(c[0]))

beforeEach(() => { m.post.mockReset(); m.alert.mockReset(); m.confirm.mockReset() })

describe('OrgImportModal', () => {
  it('reads the file here and sends the server nothing of it but the export id', async () => {
    server()
    const w = await open()
    expect(w.text()).toContain('원본 조직')
    expect(posted()).toEqual(['/manage/transfer/org/context'])
    expect(m.post.mock.calls[0]![1]).toEqual({ exportId: 'ex-1' })
  })

  it('starts from the defaults: me, archived for the rest, the team of the same name, a free prefix', async () => {
    server()
    const w = await open()
    expect((w.find('[data-test=user-u1]').element as HTMLSelectElement).value).toBe('me@t.example')
    expect((w.find('[data-test=user-u2]').element as HTMLSelectElement).value).toBe(CREATE_ARCHIVED)
    expect((w.find('[data-test=team-t1]').element as HTMLSelectElement).value).toBe('team-dev')
    expect((w.find('[data-test=prefix-k1]').element as HTMLInputElement).value).toBe('WEB2')
    await w.find('[data-test=prefix-k1]').setValue('WEB')
    expect(w.find('[data-test=place-problem-k1]').exists()).toBe(true)
    expect(w.find('[data-test=start]').attributes('disabled')).toBeDefined()
  })

  it('creates what the org lacks, then brings each project in through its own import', async () => {
    server()
    const w = await open()
    await w.find('[data-test=start]').trigger('click')
    await vi.waitFor(async () => { await flushPromises(); expect(posted()).toContain('/manage/transfer/org/finish') })
    const begin = m.post.mock.calls.find(([p]) => p === '/manage/transfer/org/begin')![1]
    expect(begin.mapping).toEqual({ users: { u1: 'me@t.example', u2: CREATE_ARCHIVED }, teams: { t1: 'team-dev' } })
    const part = m.post.mock.calls.find(([p]) => p === '/manage/transfer/projects/begin')![1]
    expect(part.orgImport).toBe('tok')
    expect(part.target).toMatchObject({ prefix: 'WEB2', teamId: 'team-dev' })
    expect(w.emitted('imported')).toBeTruthy()
  })

  it('a file whose import stopped continues, and can be stopped', async () => {
    server(context({ resume: handle() }))
    m.confirm.mockResolvedValue(true)
    const w = await open()
    expect(w.find('[data-test=resume]').exists()).toBe(true)
    expect(w.find('[data-test=people]').exists()).toBe(false)
    m.post.mockImplementationOnce(async () => ({ done: true, kept: { teams: 0, people: 1 } }))
    await w.find('[data-test=stop]').trigger('click')
    await flushPromises()
    expect(posted()).toContain('/manage/transfer/org/abort')
    expect(w.emitted('close')).toBeTruthy()
  })
})
