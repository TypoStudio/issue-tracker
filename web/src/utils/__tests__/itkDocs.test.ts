// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/api/client', () => api)

import { arrangeDocs, beginDocsImport, docPeople, exportDocsAsItk, fetchDocsContext, summarizeDocsArchive, validateDocsArchive } from '@/utils/itkDocs'
import { buildItkDocsArchive, readItkDocsArchive, readItkArchive, readItkProjectArchive } from '@/utils/itkArchive'
import { ItkValidationError } from '@/utils/itkValidate'
import { runDocsImport } from '@/utils/itkProject'

const doc = (ref: string, over: Record<string, any> = {}) => ({ ref, parentRef: null, code: `ORG-${ref}`, order: 0, visibility: 'org', title: `제목 ${ref}`, bodyHtml: '', attachments: [], reactions: [], tags: [], ...over })
const FILE = { id: 'f1', path: 'files/f1/a.txt', name: 'a.txt', size: 5, contentType: 'text/plain', role: 'attachment' as const }

function payload(chunks: any[], over: Record<string, any> = {}) {
  return { manifest: { format: 'itk' as const, formatVersion: 1, kind: 'docs', exportId: 'e-1', exportedBy: 'p1', chunks: chunks.length, source: { orgName: '원본' }, files: [FILE], ...over }, space: { kind: 'org', name: '' }, people: [{ ref: 'p1', name: 'A', email: 'a@x.example' }, { ref: 'p2', name: '홍', email: 'hong@s.example' }], chunks }
}
const bodies = new Map([['f1', new TextEncoder().encode('hello')]])
const sample = () => [{ docs: [doc('a', { createdBy: 'p2', attachments: [{ file: 'f1' }], reactions: [{ person: 'p1', value: 'like' }] }), doc('b', { parentRef: 'a', visibility: 'team' })], versions: [{ doc: 'a', ts: '2026-01-01T00:00:00.000Z', title: 'v', bodyHtml: 'old', updatedBy: 'p2' }], comments: [{ ref: 'c1', doc: 'a', author: 'p2', body: '댓글', ts: '2026-01-02T00:00:00.000Z', attachments: [] }] }]
const archive = async (chunks = sample()) => readItkDocsArchive(new File([buildItkDocsArchive(payload(chunks) as any, bodies)], 'd.itk'))

beforeEach(() => { api.get.mockReset(); api.post.mockReset() })

describe('arrangeDocs', () => {
  const counts = new WeakMap<object, number>()
  it('puts parents before children and siblings in their order', () => {
    const chunks = arrangeDocs([doc('c', { parentRef: 'a', order: 2 }), doc('b', { parentRef: 'a', order: 1 }), doc('a')], [], [], counts)
    expect(chunks.flatMap((c) => c.docs).map((d) => d.ref)).toEqual(['a', 'b', 'c'])
  })

  it('makes a page whose parent is outside the file a top-level one', () => {
    const [chunk] = arrangeDocs([doc('x', { parentRef: 'hidden' })], [], [], counts)
    expect(chunk!.docs[0].parentRef).toBeNull()
  })

  it('keeps versions and comments no earlier than their document, and within each limit', () => {
    const docs = Array.from({ length: 151 }, (_, i) => doc(`d${i}`))
    const chunks = arrangeDocs(docs, [{ doc: 'd150', ts: 't', title: '', bodyHtml: '' }], [], counts)
    expect(chunks.map((c) => c.docs.length)).toEqual([150, 1])
    const holder = chunks.findIndex((c) => c.docs.some((d) => d.ref === 'd150'))
    expect(chunks.findIndex((c) => c.versions.length)).toBeGreaterThanOrEqual(holder)
    const big = Array.from({ length: 3 }, (_, i) => doc(`b${i}`, { bodyHtml: 'x'.repeat(2 * 1024 * 1024) }))
    expect(arrangeDocs(big, [], [], counts).map((c) => c.docs.length)).toEqual([2, 1])
  })

  it('flattens a tree deeper than the format allows rather than losing it', () => {
    const deep = Array.from({ length: 70 }, (_, i) => doc(`d${i}`, { parentRef: i ? `d${i - 1}` : null }))
    expect(arrangeDocs(deep, [], [], counts).flatMap((c) => c.docs).length).toBe(70)
  })
})

describe('export', () => {
  it('walks every page and names the file for documents', async () => {
    const first = { format: 'itk', formatVersion: 1, kind: 'docs', exportedAt: 'x', exportedBy: 'p1', source: {}, options: {}, space: { kind: 'org' } }
    api.get.mockResolvedValueOnce({ exportId: 'e', docs: [doc('a')], versions: [], comments: [], people: [{ ref: 'p1', name: 'A', email: '' }], files: [], fileUrls: {}, warnings: [], nextCursor: 'c1', first })
      .mockResolvedValueOnce({ exportId: 'e', docs: [doc('b')], versions: [], comments: [], people: [], files: [], fileUrls: {}, warnings: [{ kind: 'trimmed', name: 'x' }], nextCursor: null })
    const saved: Blob[] = []
    let name = ''
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => { saved.push(b); return 'blob:x' }, revokeObjectURL: () => {} }))
    vi.spyOn(document, 'createElement').mockReturnValue({ click() {}, remove() {}, set href(_v: string) {}, set download(v: string) { name = v } } as any)
    vi.spyOn(document.body, 'appendChild').mockImplementation((n) => n)
    const warnings = await exportDocsAsItk({ spaceId: 'org', orgSlug: 'acme', include: { attachments: true, comments: true, versions: true, reactions: true }, reason: '이관' })
    expect(warnings).toHaveLength(1)
    expect(name).toMatch(/^itk-acme-docs-\d{4}-\d{2}-\d{2}\.itk$/)
    expect(new URL(api.get.mock.calls[0]![0], 'http://x').searchParams.get('reason')).toBe('이관')
    expect(new URL(api.get.mock.calls[1]![0], 'http://x').searchParams.get('reason')).toBeNull()
    const read = await readItkDocsArchive(saved[0]!)
    expect(read.payload.chunks.flatMap((c) => c.docs).map((d) => d.ref).sort()).toEqual(['a', 'b'])
    vi.restoreAllMocks()
  })
})

describe('reading a file', () => {
  it('round trips and summarises', async () => {
    const a = await archive()
    expect(summarizeDocsArchive(a)).toMatchObject({ docs: 2, versions: 1, comments: 1, files: 1, visibility: { org: 1, team: 1, private: 0 } })
    expect(() => validateDocsArchive(a)).not.toThrow()
  })

  it('refuses a broken tree before anything is sent', async () => {
    const a = await archive([{ docs: [doc('b', { parentRef: 'a' }), doc('a')], versions: [], comments: [] }])
    expect(() => validateDocsArchive(a)).toThrow(ItkValidationError)
    expect(api.post).not.toHaveBeenCalled()
  })

  it('says which importer a file belongs to', async () => {
    const f = new File([buildItkDocsArchive(payload(sample()) as any, bodies)], 'd.itk')
    await expect(readItkArchive(f)).rejects.toMatchObject({ code: 'wrong_kind_docs' })
    await expect(readItkProjectArchive(f)).rejects.toMatchObject({ code: 'wrong_kind_docs' })
  })

  it('lists who appears, with suggestions only', async () => {
    const a = await archive()
    const people = docPeople(a.payload.people, a.payload.chunks, 'p1', [{ userId: 'u', name: 'H', email: 'hong@s.example' }], 'me')
    expect(people.find((p) => p.ref === 'p1')).toMatchObject({ matchedUserId: 'me', matchedBy: 'exporter' })
    expect(people.find((p) => p.ref === 'p2')).toMatchObject({ matchedUserId: 'u', matchedBy: 'email' })
  })
})

describe('import', () => {
  it('asks about the target with nothing from the file', async () => {
    const a = await archive()
    api.post.mockResolvedValue({})
    await fetchDocsContext('org', a)
    const sent = JSON.stringify(api.post.mock.calls[0]![1])
    expect(sent).not.toMatch(/제목|댓글|hong/)
  })

  it('sends a header with no bodies', async () => {
    const a = await archive()
    api.post.mockResolvedValue({ token: 't' })
    await beginDocsImport({ archive: a, spaceId: 'org', mapping: { users: {} }, confirmDuplicate: false, personalData: 'name_only', visibility: { org: { mode: 'org' } }, confirmWiden: false })
    const body = api.post.mock.calls[0]![1]
    expect(body.payload.index).toHaveLength(2)
    expect(JSON.stringify(body.payload)).not.toMatch(/댓글|제목/)
    expect(body.payload.chunkHashes[0]).toMatch(/^[0-9a-f]{64}$/)
  })

  it('uploads each file with its owner and sends the same bytes it hashed', async () => {
    const a = await archive()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('')))
    api.post.mockImplementation(async (path: string) => {
      if (path.endsWith('/prepare')) return { uploads: [{ fileId: 'f1', url: 'http://s/put', contentType: 'text/plain' }] }
      if (path.endsWith('/chunk')) return { done: true }
      return {}
    })
    await runDocsImport(a, { token: 't', projectId: 'org', nextSeq: 1, totalSeq: 1, phases: { releaseSteps: 0, chunks: 0, links: 0, docChunks: 1 } })
    const calls = Object.fromEntries(api.post.mock.calls.map((c) => [String(c[0]).split('/').pop(), c[1]]))
    expect(calls.prepare.files[0]).toMatchObject({ id: 'f1', doc: 'a', size: 5 })
    expect(calls.chunk.docs).toHaveLength(2)
    expect(calls.finish).toEqual({ token: 't' })
  })
})
