import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/api/client', () => api)

import { buildItkProjectArchive, ItkError, readItkArchive, readItkProjectArchive, type ItkProjectArchive } from '@/utils/itkArchive'
import { ItkValidationError, validateProjectHeader } from '@/utils/itkValidate'
import {
  abortProjectImport, arrangeIssues, beginProjectImport, buildProjectPreview, exportProjectAsItk, fetchProjectContext, runProjectImport, summarizeProjectArchive, validateProjectArchive,
  type ProjectImportContext,
} from '@/utils/itkProject'
import { buildItkArchive } from '@/utils/itkArchive'

const FILE = { id: 'f1', path: 'files/f1/a.txt', name: 'a.txt', size: 5, contentType: 'text/plain', role: 'attachment' as const }

function archive(): ItkProjectArchive {
  return {
    payload: {
      manifest: { format: 'itk', formatVersion: 1, kind: 'project', exportId: 'e-1', exportedBy: 'p1', chunks: 2, source: { orgName: '원본' }, files: [FILE] },
      project: { name: '비밀 프로젝트', prefix: 'SRC', maxFileSizeMb: 3 },
      releases: [{ ref: 'r1', code: 'v1', title: 'T', status: 'planned' }],
      people: [{ ref: 'p1', name: '내보낸', email: 'x@s.example' }, { ref: 'p2', name: '김', email: 'Kim@T.example' }, { ref: 'p3', name: '홍길동', email: 'gone@s.example' }],
      chunks: [
        [{ ref: 'i1', parentRef: null, code: 'SRC-1', title: '비밀 제목', status: 'weird', type: 'task', reporter: 'p3', assignees: ['p2'], watchers: [], tags: ['a'], releaseRef: 'r1', attachments: [{ file: 'f1' }], comments: [{ ref: 'c1', author: 'p1', content: '비밀 댓글' }], links: [{ relation: 'blocks', targetRef: 'i2' }] }],
        [{ ref: 'i2', parentRef: null, code: 'SRC-2', title: 'B', status: 'backlog', assignees: [], watchers: [], tags: ['a', 'b'], attachments: [], comments: [], links: [{ relation: 'blocked-by', targetRef: 'i1' }, { relation: 'relates-to', targetCode: 'OUT-1' }] }],
      ],
    },
    files: new Map([['f1', new TextEncoder().encode('hello') as Uint8Array<ArrayBuffer>]]),
  }
}

const context: ProjectImportContext = {
  target: { mode: 'new', projectId: null, name: 'N', prefix: 'N', empty: true, maxFileBytes: 4 },
  options: { status: [{ key: 'backlog', label: 'B' }], type: [{ key: 'task', label: 'T' }], priority: [], resolution: [], customField: [] },
  duplicates: [],
  resume: null,
}

let saved: Blob[]
beforeEach(() => {
  api.get.mockReset(); api.post.mockReset(); vi.unstubAllGlobals(); saved = []
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => { saved.push(b); return 'blob:x' }, revokeObjectURL: () => {} }))
  vi.stubGlobal('document', { createElement: () => ({ click() {}, remove() {}, set href(_v: string) {}, set download(_v: string) {} }), body: { appendChild() {} } })
})

describe('project archive', () => {
  it('round-trips, one file per chunk', async () => {
    const a = archive()
    const zip = buildItkProjectArchive(a.payload, new Map([['f1', a.files.get('f1')!]]))
    const read = await readItkProjectArchive(new Blob([zip]))
    expect(read.payload.chunks).toHaveLength(2)
    expect(read.payload.project.name).toBe('비밀 프로젝트')
    expect(read.payload.releases).toHaveLength(1)
  })

  it('keeps project and issue files apart, with a message that says which', async () => {
    const a = archive()
    const projectZip = new Blob([buildItkProjectArchive(a.payload, new Map([['f1', a.files.get('f1')!]]))])
    await expect(readItkArchive(projectZip)).rejects.toMatchObject({ code: 'wrong_kind_project' })
    const issueZip = new Blob([buildItkArchive({ manifest: { format: 'itk', formatVersion: 1, kind: 'issue', files: [] }, issues: [], people: [] }, new Map())])
    await expect(readItkProjectArchive(issueZip)).rejects.toMatchObject({ code: 'wrong_kind_issue' })
  })

  it('refuses a missing chunk', async () => {
    const a = archive()
    a.payload.manifest.chunks = 3
    await expect(readItkProjectArchive(new Blob([buildItkProjectArchive({ ...a.payload, chunks: a.payload.chunks }, new Map([['f1', a.files.get('f1')!]]))]))).rejects.toBeInstanceOf(ItkError)
  })

  it('validates a good file and names the problem in a bad one', () => {
    expect(() => validateProjectArchive(archive())).not.toThrow()
    const bad = archive()
    bad.payload.chunks[0]![0].reporter = 'p99'
    expect(() => validateProjectArchive(bad)).toThrow(ItkValidationError)
  })

  it('summarises locally', () => {
    expect(summarizeProjectArchive(archive())).toMatchObject({ projectName: '비밀 프로젝트', issues: 2, comments: 1, files: 1, releases: 1, tags: 2, links: 3, totalBytes: 5 })
  })
})

describe('project preview', () => {
  const members = [{ userId: 'kim@t.example', name: '김', email: 'kim@t.example' }]

  it('suggests people from the file against members the client already has', () => {
    const p = buildProjectPreview(archive(), context, members, 'me@t.example')
    const by = Object.fromEntries(p.people.map((x) => [x.ref, x]))
    expect(by.p1).toMatchObject({ matchedUserId: 'me@t.example', matchedBy: 'exporter' })
    expect(by.p2).toMatchObject({ matchedUserId: 'kim@t.example', matchedBy: 'email' })
    expect(by.p3).toMatchObject({ matchedUserId: '', matchedBy: null })
    expect(p.unknown.status).toEqual([{ key: 'weird', count: 1 }])
    expect(p.oversizedFiles).toEqual([{ name: 'a.txt', size: 5 }])
  })

  it('asks the server only about the target and export id', async () => {
    api.post.mockResolvedValue(context)
    await fetchProjectContext({ mode: 'new', name: 'N', prefix: 'P' }, 'e-1', 3)
    const body = api.post.mock.calls[0]![1]
    expect(body).toEqual({ target: { mode: 'new', name: 'N', prefix: 'P' }, exportId: 'e-1', sourceMaxMb: 3, sourceTemplate: 'default' })
    expect(JSON.stringify(body)).not.toMatch(/비밀/)
  })
})

describe('project import run', () => {
  const job = { token: 't', projectId: 'pid', nextSeq: 1, totalSeq: 4, phases: { releaseSteps: 1, chunks: 2, links: 1 } }
  const put = vi.fn(async () => new Response(''))
  function server(chunk: (body: any) => any = () => ({ done: true })) {
    put.mockClear(); vi.stubGlobal('fetch', put)
    api.post.mockImplementation(async (path: string, body: any) => {
      if (path.endsWith('/prepare')) return { uploads: [{ fileId: 'f1', url: 'u', contentType: 'text/plain' }] }
      if (path.endsWith('/chunk')) return chunk(body)
      return {}
    })
  }
  const paths = () => api.post.mock.calls.map((c) => `${c[0].split('/').pop()}${c[1].seq ?? ''}`)

  it('sends the header with the people and an index, without issue content', async () => {
    api.post.mockResolvedValue(job)
    await beginProjectImport({ archive: archive(), target: { mode: 'new', name: 'N', prefix: 'P' }, mapping: { users: {} } as any, confirmDuplicate: false, personalData: 'anonymize' })
    const body = api.post.mock.calls[0]![1]
    expect(body.personalData).toBe('anonymize')
    expect(body.payload.index.map((e: any) => [e.ref, e.seq])).toEqual([['i1', 1], ['i2', 2]])
    expect(JSON.stringify(body.payload)).not.toMatch(/비밀 제목|비밀 댓글/)
    expect(body.payload.linkBatches).toBe(1)
    expect(body.payload.manifest.files).toBeUndefined()
  })

  it('runs every step in order and finishes', async () => {
    server()
    await runProjectImport(archive(), job)
    expect(paths()).toEqual(['chunk1', 'prepare', 'chunk2', 'chunk3', 'chunk4', 'finish'])
    expect((put.mock.calls[0] as any[])[1].headers).toEqual({ 'Content-Type': 'text/plain' })
  })

  it('sends a link between two issues once, and one leaving the file as it is', async () => {
    server()
    await runProjectImport(archive(), job)
    const links = api.post.mock.calls.find((c) => c[1].seq === 4)![1].links
    expect(links).toHaveLength(2)
    expect(links.filter((l: any) => l.targetRef)).toHaveLength(1)
  })

  it('repeats a step the server stopped in time', async () => {
    let times = 0
    server((body) => (body.seq === 2 && ++times === 1 ? { done: false } : { done: true }))
    await runProjectImport(archive(), job)
    expect(paths()).toEqual(['chunk1', 'prepare', 'chunk2', 'chunk2', 'chunk3', 'chunk4', 'finish'])
  })

  it('starts at the step the server says', async () => {
    server()
    await runProjectImport(archive(), { ...job, nextSeq: 3 })
    expect(paths()).toEqual(['chunk3', 'chunk4', 'finish'])
  })

  it('strips links from a chunk, leaving them for the link step', async () => {
    server()
    await runProjectImport(archive(), job)
    const chunk = api.post.mock.calls.find((c) => c[1].seq === 2)![1]
    expect(chunk.issues[0].links).toBeUndefined()
    expect(chunk.files.map((f: any) => f.id)).toEqual(['f1'])
  })

  it('stops at the failure, without finishing', async () => {
    server((body) => { if (body.seq === 3) throw new Error('down'); return { done: true } })
    await expect(runProjectImport(archive(), job)).rejects.toThrow('down')
    expect(paths()).not.toContain('finish')
  })

  it('abort repeats until the server is done', async () => {
    let n = 0
    api.post.mockImplementation(async () => ({ done: ++n === 3 }))
    await abortProjectImport('t')
    expect(api.post).toHaveBeenCalledTimes(3)
  })
})

describe('project export', () => {
  const base = { format: 'itk', formatVersion: 1, kind: 'project', exportedAt: 'x', exportedBy: 'p1', source: {}, options: {}, project: { name: 'P', prefix: 'SRC' }, releases: [] }
  const args = { projectId: 'p', prefix: 'SRC', orgSlug: 'acme', include: { attachments: true, comments: true }, reason: '이관' }

  describe('arrangeIssues', () => {
    const issue = (ref: string, over: Record<string, any> = {}) => ({ ref, parentRef: null, createdAt: '2026-01-01', comments: [], links: [], ...over })

    it('puts a parent before its children whatever order the store gave', () => {
      const chunks = arrangeIssues([issue('kid', { parentRef: 'b' }), issue('a', { createdAt: '2026-03-01' }), issue('b', { createdAt: '2026-02-01' })], new Map())
      expect(chunks.flat().map((i) => i.ref)).toEqual(['b', 'kid', 'a'])
    })

    it('makes an issue whose parent is not in the file a top-level one, and a deeper one too', () => {
      const chunks = arrangeIssues([issue('orphan', { parentRef: 'hidden' }), issue('root'), issue('mid', { parentRef: 'root' }), issue('deep', { parentRef: 'mid' })], new Map())
      const byRef = new Map(chunks.flat().map((i) => [i.ref, i]))
      expect(byRef.get('orphan').parentRef).toBeNull()
      expect(byRef.get('mid').parentRef).toBe('root')
      expect(byRef.get('deep').parentRef).toBeNull()
    })

    it('keeps a link to something outside the file as text', () => {
      const chunks = arrangeIssues([issue('a', { links: [{ relation: 'blocks', targetRef: 'gone', targetCode: 'X-1' }, { relation: 'blocks', targetRef: 'b' }] }), issue('b')], new Map())
      expect(chunks.flat().find((i) => i.ref === 'a').links.map((l: any) => l.targetRef)).toEqual([null, 'b'])
    })

    it('starts a new chunk at each limit, so no chunk is refused on import', () => {
      const count = (n: number, over: Record<string, any> = {}) => Array.from({ length: n }, (_, i) => issue(`i${i}`, over))
      expect(arrangeIssues(count(301), new Map()).map((c) => c.length)).toEqual([150, 150, 1])
      const noisy = { comments: Array.from({ length: 500 }, () => ({})) }
      expect(arrangeIssues(count(5, noisy), new Map()).map((c) => c.length)).toEqual([4, 1])
      const files = new Map(count(3).map((i) => [i.ref, 300]))
      expect(arrangeIssues(count(3), files).map((c) => c.length)).toEqual([1, 1, 1])
      const big = { description: 'x'.repeat(2 * 1024 * 1024) }
      expect(arrangeIssues(count(3, big), new Map()).map((c) => c.length)).toEqual([2, 1])
    })

    it('hands back chunks the header validator accepts', () => {
      const chunks = arrangeIssues([issue('kid', { parentRef: 'p', code: 'S-1-1' }), issue('p', { code: 'S-1' })], new Map())
      const index = chunks.flatMap((c, n) => c.map((i) => ({ ref: i.ref, parentRef: i.parentRef, code: i.code, seq: n + 1 })))
      expect(() => validateProjectHeader({ manifest: { format: 'itk', formatVersion: 1, kind: 'project', exportId: 'e', chunks: chunks.length, source: {} }, project: { name: 'n', prefix: 'P' }, releases: [], people: [], index, chunkHashes: chunks.map(() => 'a'.repeat(64)) })).not.toThrow()
    })
  })

  it('walks every page into one archive', async () => {
    api.get.mockResolvedValueOnce({ exportId: 'e', issues: [{ ref: 'i1' }], people: [{ ref: 'p1' }], files: [{ ...FILE }], fileUrls: { f1: 'u1' }, warnings: [], total: 2, nextCursor: 'c1', first: base })
      .mockResolvedValueOnce({ exportId: 'e', issues: [{ ref: 'i2' }], people: [{ ref: 'p1' }], files: [], fileUrls: {}, warnings: [{ kind: 'trimmed', name: 'x' }], total: 2, nextCursor: null })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('hello')))
    const warnings = await exportProjectAsItk(args)
    expect(warnings).toHaveLength(1)
    const firstQuery = new URL(api.get.mock.calls[0]![0], 'http://x').searchParams
    expect(firstQuery.get('reason')).toBe('이관')
    expect(new URL(api.get.mock.calls[1]![0], 'http://x').searchParams.get('reason')).toBeNull()
    const read = await readItkProjectArchive(saved[0]!)
    expect(read.payload.chunks.flat().map((i: any) => i.ref)).toEqual(['i1', 'i2'])
    expect(read.payload.people).toHaveLength(1)
    expect(read.payload.manifest.exportId).toBe('e')
  })

  it('writes nothing if the server refuses', async () => {
    api.get.mockRejectedValue(new Error('no'))
    await expect(exportProjectAsItk(args)).rejects.toThrow('no')
    expect(saved).toHaveLength(0)
  })

  it('aborts on an attachment it cannot fetch, skips a dead inline image', async () => {
    api.get.mockResolvedValue({ exportId: 'e', issues: [{ ref: 'i1' }], people: [], files: [{ ...FILE }], fileUrls: { f1: 'u' }, warnings: [], total: 1, nextCursor: null, first: base })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    await expect(exportProjectAsItk(args)).rejects.toThrow('a.txt')
    api.get.mockResolvedValue({ exportId: 'e', issues: [{ ref: 'i1' }], people: [], files: [{ ...FILE, role: 'inline', name: 'x.png', originalUrl: 'http://x' }], fileUrls: { f1: 'u' }, warnings: [], total: 1, nextCursor: null, first: base })
    const warnings = await exportProjectAsItk(args)
    expect(warnings.map((w) => w.kind)).toEqual(['inline_image_skipped'])
  })
})

describe('CRM project files', () => {
  function crmArchive(): ItkProjectArchive {
    const a = archive()
    a.payload.project.template = 'crm'
    a.payload.crm = { accounts: [{ ref: 'a1', name: '에이컴퍼니', contacts: [{ ref: 'k1', name: '김담당', phones: ['010-1'], email: 'kim@a.example' }] }, { ref: 'a2', name: '비컴퍼니', contacts: [] }] }
    for (const i of a.payload.chunks.flat()) { i.accountRef = 'a1'; i.contactRef = 'k1'; i.crm = { channel: 'phone' } }
    return a
  }

  it('round-trips the companies and checks the tickets against them', async () => {
    const a = crmArchive()
    const read = await readItkProjectArchive(new Blob([buildItkProjectArchive(a.payload, new Map([['f1', a.files.get('f1')!]]))]))
    expect(read.payload.crm!.accounts.map((x: any) => x.name)).toEqual(['에이컴퍼니', '비컴퍼니'])
    expect(() => validateProjectArchive(read)).not.toThrow()
    expect(summarizeProjectArchive(read).crm).toEqual({ accounts: 2, contacts: 1 })
    read.payload.chunks[0]![0].contactRef = 'nope'
    expect(() => validateProjectArchive(read)).toThrow(ItkValidationError)
  })

  it('an ordinary project has no CRM summary, and a CRM one without companies is refused', () => {
    expect(summarizeProjectArchive(archive()).crm).toBeNull()
    const a = crmArchive()
    delete a.payload.crm
    expect(() => validateProjectArchive(a)).toThrow(/crm: required/)
  })

  it('suggests joining the existing company of the same name', () => {
    const p = buildProjectPreview(crmArchive(), { ...context, accounts: [{ id: 'old', name: ' 에이컴퍼니 ' }] }, [], 'me')
    expect(p.accounts).toEqual([{ ref: 'a1', name: '에이컴퍼니', contacts: 1, matchedAccountId: 'old' }, { ref: 'a2', name: '비컴퍼니', contacts: 0, matchedAccountId: '' }])
  })

  it('sends the companies in the header and runs their step first', async () => {
    api.post.mockResolvedValue({})
    await beginProjectImport({ archive: crmArchive(), target: { mode: 'new', name: 'N', prefix: 'P' }, mapping: { users: {}, accounts: { a1: 'old' } } as any, confirmDuplicate: false, personalData: 'name_only' })
    const body = api.post.mock.calls[0]![1]
    expect(body.payload.crm.accounts).toHaveLength(2)
    expect(body.mapping.accounts).toEqual({ a1: 'old' })

    api.post.mockReset()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('')))
    api.post.mockImplementation(async (path: string) => (path.endsWith('/prepare') ? { uploads: [] } : { done: true }))
    await runProjectImport(crmArchive(), { token: 't', projectId: 'pid', nextSeq: 1, totalSeq: 5, phases: { crmSteps: 1, releaseSteps: 1, chunks: 2, links: 1 } })
    const sent = api.post.mock.calls.filter((c) => c[0].endsWith('/chunk')).map((c) => [c[1].seq, c[1].issues ? 'issues' : c[1].links ? 'links' : 'empty'])
    expect(sent).toEqual([[1, 'empty'], [2, 'empty'], [3, 'issues'], [4, 'issues'], [5, 'links']])
  })

  it('export gathers the companies of every page into the file, and asks for contacts only when chosen', async () => {
    const head = { format: 'itk', formatVersion: 1, kind: 'project', exportedAt: 'x', exportedBy: 'p1', source: {}, options: {}, project: { name: 'C', prefix: 'CS', template: 'crm' }, releases: [] }
    const company = (ref: string) => ({ ref, name: ref, contacts: [] })
    api.get.mockResolvedValueOnce({ exportId: 'e', issues: [{ ref: 'i1', accountRef: 'a1' }], people: [], files: [], fileUrls: {}, warnings: [], nextCursor: 'c', accounts: [company('a1')], first: head })
      .mockResolvedValueOnce({ exportId: 'e', issues: [{ ref: 'i2', accountRef: 'a2' }], people: [], files: [], fileUrls: {}, warnings: [], nextCursor: null, accounts: [company('a1'), company('a2')] })
    await exportProjectAsItk({ projectId: 'p', prefix: 'CS', orgSlug: 'acme', include: { attachments: true, comments: true, contacts: false }, reason: '이관' })
    expect(new URL(api.get.mock.calls[0]![0], 'http://x').searchParams.get('contacts')).toBe('0')
    const read = await readItkProjectArchive(saved[0]!)
    expect(read.payload.crm!.accounts.map((a: any) => a.ref)).toEqual(['a1', 'a2'])
    expect(read.payload.manifest.sections.crm).toBe('data/crm.json')
  })

  it('does not ask for a CRM project\'s documents, which the server refuses (ITK_CRM_UNSUPPORTED)', async () => {
    const head = { format: 'itk', formatVersion: 1, kind: 'project', exportedAt: 'x', exportedBy: 'p1', source: {}, options: {}, project: { name: 'C', prefix: 'CS', template: 'crm' }, releases: [] }
    api.get.mockResolvedValueOnce({ exportId: 'e', issues: [{ ref: 'i1', accountRef: 'a1' }], people: [], files: [], fileUrls: {}, warnings: [], nextCursor: null, accounts: [{ ref: 'a1', name: 'a1', contacts: [] }], first: head })
    await exportProjectAsItk({ projectId: 'p', prefix: 'CS', orgSlug: 'acme', include: { attachments: true, comments: true, documents: true, contacts: false }, reason: '이관' })
    expect(api.get.mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith('/manage/transfer/docs/'))).toEqual([])
    expect((await readItkProjectArchive(saved[0]!)).payload.docChunks).toEqual([])
  })
})
