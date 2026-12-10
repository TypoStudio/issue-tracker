import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/api/client', () => api)

import { buildItkProjectArchive, ItkError, readItkProjectArchive } from '@/utils/itkArchive'
import { ItkValidationError } from '@/utils/itkValidate'
import { buildOrgPreview, CREATE_ARCHIVED, exportOrgAsItk, readItkOrgArchive, runOrgImport, summarizeOrgArchive, type OrgImportContext } from '@/utils/itkOrg'
import { listStoredZip, readZip } from '@/utils/zipRead'
import { crc32, zipStore, zipStoreBlob } from '@/utils/zipStore'

const enc = new TextEncoder()
const entry = (name: string, body: string | Uint8Array) => {
  const bytes = typeof body === 'string' ? enc.encode(body) : body
  return { name, blob: new Blob([bytes as Uint8Array<ArrayBuffer>]), crc: crc32(bytes) }
}

// A real, small project file: what one part of an org file is.
function projectPart(exportId = 'part-1') {
  return buildItkProjectArchive({
    manifest: { format: 'itk', formatVersion: 1, kind: 'project', exportId, exportedBy: 'u1', chunks: 1, source: {}, files: [] },
    project: { name: '웹', prefix: 'WEB' }, releases: [], people: [{ ref: 'u1', name: 'A', email: 'a@x.example' }, { ref: 'u9', name: 'Z', email: 'Z@x.example' }],
    chunks: [[{ ref: 'i1', parentRef: null, code: 'WEB-1', title: 'T', status: 'backlog', reporter: 'u9', assignees: ['u1'], watchers: [], attachments: [], comments: [], links: [] }]],
  }, new Map())
}

function header() {
  return {
    manifest: { format: 'itk', formatVersion: 1, kind: 'org', exportId: 'ex-1', exportedBy: 'u1', exportedAt: '2026-11-01T00:00:00.000Z', source: { orgName: '원본' }, files: [], parts: [] as any[] },
    org: {
      users: [
        { ref: 'u1', name: 'A', email: 'a@x.example' },
        { ref: 'u2', name: 'B', email: 'B@t.example', teamRef: 't1' },
        { ref: 'u3', name: 'C', email: 'c@x.example', withdrawn: true },
        { ref: 'u4', name: 'D', email: '' },
      ],
      teams: [{ ref: 't1', name: '개발' }, { ref: 't2', name: '디자인' }],
      config: { statuses: [{ key: 'qa', label: 'QA' }, { key: 'backlog', label: 'B' }] },
      projects: [{ key: 'k1', part: 'p1', name: '웹', prefix: 'WEB', teamRef: 't1' }, { key: 'k2', part: null, docsPart: null, name: '빈', prefix: 'EMP' }],
    },
  }
}

function orgFile(mutate: (h: ReturnType<typeof header>, entries: ReturnType<typeof entry>[]) => void = () => {}) {
  const h = header()
  const part = projectPart()
  h.manifest.parts = [{ key: 'p1', kind: 'project', size: part.length }]
  const entries = [entry('parts/p1.itk', part)]
  mutate(h, entries)
  return zipStoreBlob([entry('manifest.json', JSON.stringify(h.manifest)), entry('data/org.json', JSON.stringify(h.org)), ...entries])
}

const context = (over: Partial<OrgImportContext> = {}): OrgImportContext => ({
  members: [{ userId: 'b@t.example', name: 'B', email: 'b@t.example', withdrawn: false }, { userId: 'c@x.example', name: 'C', email: 'c@x.example', withdrawn: true }],
  teams: [{ id: 'team-dev', name: '개발 ' }],
  projects: [{ name: '웹', prefix: 'WEB' }, { name: 'x', prefix: 'WEB2' }],
  config: { statuses: ['backlog'], types: [], resolutions: [], customFields: [], taxonomies: [] },
  duplicates: [], resume: null, ...over,
})

let saved: Blob[]
beforeEach(() => {
  api.get.mockReset(); api.post.mockReset(); vi.unstubAllGlobals(); saved = []
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => { saved.push(b); return 'blob:x' }, revokeObjectURL: () => {} }))
  vi.stubGlobal('document', { createElement: () => ({ click() {}, remove() {}, set href(_v: string) {}, set download(_v: string) {} }), body: { appendChild() {} } })
})

describe('stored zip as Blobs', () => {
  it('writes the same bytes as zipStore, and both readers read it', async () => {
    const files = [{ name: 'a.txt', body: 'hello' }, { name: 'dir/한글.json', body: '{"x":1}' }]
    const blob = zipStoreBlob(files.map((f) => entry(f.name, f.body)))
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(zipStore(files))
    expect((await readZip(blob)).map((e) => new TextDecoder().decode(e.bytes))).toEqual(['hello', '{"x":1}'])
    const listed = await listStoredZip(blob, { maxEntries: 10, maxEntryBytes: 100 })
    expect(listed.map((e) => e.path)).toEqual(['a.txt', 'dir/한글.json'])
    expect(await listed[0]!.blob.text()).toBe('hello')
  })

  it('refuses an entry over its limit, too many entries, and two entries over the same bytes', async () => {
    const blob = zipStoreBlob([entry('a', 'hello'), entry('b', 'world')])
    await expect(listStoredZip(blob, { maxEntries: 10, maxEntryBytes: 4 })).rejects.toThrow('archive too large')
    await expect(listStoredZip(blob, { maxEntries: 1, maxEntryBytes: 100 })).rejects.toThrow('too many files')
    // Point the second central entry at the first one's data.
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const v = new DataView(bytes.buffer)
    let cd = bytes.length - 22
    cd = v.getUint32(cd + 16, true)
    const second = cd + 46 + 1
    v.setUint32(second + 42, 0, true)
    v.setUint16(second + 28, 1, true)
    await expect(listStoredZip(new Blob([bytes]), { maxEntries: 10, maxEntryBytes: 100 })).rejects.toThrow('overlapping')
  })

  it('refuses a compressed entry instead of reading it', async () => {
    const blob = zipStoreBlob([entry('a', 'hello')])
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const v = new DataView(bytes.buffer)
    const cd = v.getUint32(bytes.length - 22 + 16, true)
    v.setUint16(cd + 10, 8, true)
    await expect(listStoredZip(new Blob([bytes]), { maxEntries: 10, maxEntryBytes: 100 })).rejects.toThrow('compression method 8')
  })
})

describe('org archive', () => {
  it('opens the header and leaves each part in the file until it is read', async () => {
    const a = await readItkOrgArchive(orgFile())
    expect(a.header.users).toHaveLength(4)
    expect(a.orgDocsPart).toBeNull()
    const part = await readItkProjectArchive(a.parts.get('p1')!)
    expect(part.payload.project.prefix).toBe('WEB')
    expect(summarizeOrgArchive(a)).toMatchObject({ orgName: '원본', users: 4, archivedUsers: 1, teams: 2, projects: 2, emptyProjects: 1, options: 2 })
  })

  it('refuses a part whose size is not the one declared, a part nobody declared, and anything else in the file', async () => {
    await expect(readItkOrgArchive(orgFile((h) => { h.manifest.parts[0].size += 1 }))).rejects.toMatchObject({ code: 'file_mismatch' })
    await expect(readItkOrgArchive(orgFile((_h, e) => { e.push(entry('parts/zz.itk', 'x')) }))).rejects.toMatchObject({ code: 'file_mismatch' })
    await expect(readItkOrgArchive(orgFile((_h, e) => { e.push(entry('../evil.sh', 'x')) }))).rejects.toMatchObject({ code: 'bad_layout' })
    await expect(readItkOrgArchive(orgFile((_h, e) => { e.push(entry('parts/p1.itk', 'x')) }))).rejects.toMatchObject({ code: 'bad_layout' })
  })

  it('says what a file is when it is the wrong kind, either way round', async () => {
    await expect(readItkOrgArchive(new Blob([projectPart()]))).rejects.toMatchObject({ code: 'not_org' })
    await expect(readItkProjectArchive(orgFile())).rejects.toMatchObject({ code: 'wrong_kind_org' })
  })

  it('checks the header the way the server does', async () => {
    const err = await readItkOrgArchive(orgFile((h) => { h.org.users[1]!.teamRef = 't9' })).catch((e) => e)
    expect(err).toBeInstanceOf(ItkValidationError)
    expect(err.detail).toMatch(/unknown team/)
  })
})

describe('org preview', () => {
  it('maps the exporter to me, others by address (archived members too), creates the rest', async () => {
    const a = await readItkOrgArchive(orgFile())
    const p = buildOrgPreview(a, context(), 'me@t.example')
    expect(p.users.map((u) => [u.ref, u.choice, u.matchedBy])).toEqual([
      ['u1', 'me@t.example', 'exporter'],
      ['u2', 'b@t.example', 'email'],
      ['u3', 'c@x.example', 'email'],
      ['u4', '', null],
    ])
    expect(buildOrgPreview(a, context({ members: [] }), 'me@t.example').users[1]!.choice).toBe(CREATE_ARCHIVED)
    expect(p.teams.map((x) => x.choice)).toEqual(['team-dev', ''])
    // WEB and WEB2 are taken, and so is the name.
    expect(p.projects.map((x) => [x.name, x.prefix])).toEqual([['웹 (2)', 'WEB3'], ['빈', 'EMP']])
    expect(p.addedOptions).toBe(1)
  })
})

describe('org export', () => {
  it('puts every project in as its own file, and an empty one only in the header', async () => {
    const first = { format: 'itk', formatVersion: 1, kind: 'project', exportedAt: 'x', exportedBy: 'p1', source: {}, options: {}, project: { name: '웹', prefix: 'WEB' }, releases: [] }
    api.get.mockImplementation(async (url: string) => {
      if (url.startsWith('/manage/transfer/org/export')) {
        return {
          exportId: 'ex', warnings: [],
          head: { manifest: { format: 'itk', formatVersion: 1, kind: 'org', exportId: 'ex', exportedBy: 'p1', source: { orgName: 'S' } }, users: [{ ref: 'p1', name: 'A', email: 'a@x.example' }], teams: [], config: {} },
          projects: [{ id: 'a', name: '웹', prefix: 'WEB', template: 'default', color: '', confidential: false, teamRef: null }, { id: 'b', name: '빈', prefix: 'EMP', template: 'default', color: '', confidential: false, teamRef: null }],
        }
      }
      if (url.startsWith('/manage/transfer/projects/a/')) return { exportId: 'pa', issues: [{ ref: 'i1', code: 'WEB-1', title: 'T', assignees: [], watchers: [], attachments: [], comments: [], links: [] }], people: [{ ref: 'p1', name: 'A', email: 'a@x.example' }], files: [], fileUrls: {}, warnings: [], nextCursor: null, first }
      if (url.startsWith('/manage/transfer/projects/b/')) throw Object.assign(new Error('empty'), { errorCode: 'ITK_PROJECT_EMPTY' })
      if (url.startsWith('/manage/transfer/docs/export')) throw Object.assign(new Error('empty'), { errorCode: 'ITK_DOCS_EMPTY' })
      throw new Error(url)
    })
    await exportOrgAsItk({ orgSlug: 'acme', include: { attachments: true, comments: true, contacts: false }, reason: '이전' })
    expect(new URL(api.get.mock.calls[0]![0], 'http://x').searchParams.get('reason')).toBe('이전')
    // Every project carries the same reason, so each is on record too.
    expect(api.get.mock.calls.filter(([u]) => String(u).includes('reason=')).length).toBeGreaterThanOrEqual(3)
    const a = await readItkOrgArchive(saved[0]!)
    expect(a.header.projects.map((p) => [p.key, p.part, p.docsPart])).toEqual([['p1', 'p1', null], ['p2', null, null]])
    expect((await readItkProjectArchive(a.parts.get('p1')!)).payload.manifest.exportId).toBe('pa')
  })

  it('does not ask for the documents of an empty CRM project, which the server refuses', async () => {
    api.get.mockImplementation(async (url: string) => {
      if (url.startsWith('/manage/transfer/org/export')) {
        return {
          exportId: 'ex', warnings: [],
          head: { manifest: { format: 'itk', formatVersion: 1, kind: 'org', exportId: 'ex', exportedBy: 'p1', source: {} }, users: [{ ref: 'p1', name: 'A', email: 'a@x.example' }], teams: [], config: {} },
          projects: [{ id: 'c', name: '고객', prefix: 'CS', template: 'crm', color: '', confidential: false, teamRef: null }],
        }
      }
      if (url.startsWith('/manage/transfer/projects/c/')) throw Object.assign(new Error('empty'), { errorCode: 'ITK_PROJECT_EMPTY' })
      if (url.startsWith('/manage/transfer/docs/export?spaceId=c')) throw Object.assign(new Error('crm'), { errorCode: 'ITK_CRM_UNSUPPORTED' })
      if (url.startsWith('/manage/transfer/docs/export')) throw Object.assign(new Error('empty'), { errorCode: 'ITK_DOCS_EMPTY' })
      throw new Error(url)
    })
    await exportOrgAsItk({ orgSlug: 'acme', include: { attachments: true, comments: true, contacts: false }, reason: '이전' })
    const a = await readItkOrgArchive(saved[0]!)
    expect(a.header.projects.map((p) => [p.key, p.part, p.docsPart])).toEqual([['p1', null, null]])
  })

  it('saves nothing when a project fails', async () => {
    api.get.mockImplementation(async (url: string) => {
      if (url.startsWith('/manage/transfer/org/export')) return { exportId: 'ex', warnings: [], head: { manifest: {}, users: [], teams: [], config: {} }, projects: [{ id: 'a', name: 'n', prefix: 'P' }] }
      throw new Error('denied')
    })
    await expect(exportOrgAsItk({ orgSlug: 'acme', include: { attachments: true, comments: true, contacts: false }, reason: 'r' })).rejects.toThrow('denied')
    expect(saved).toHaveLength(0)
  })
})

describe('org import run', () => {
  it('skips what is in, maps a part\'s people through the org import, and finishes', async () => {
    const a = await readItkOrgArchive(orgFile())
    const handle = { token: 'tok', userMap: { u1: 'me@t.example', u2: 'b@t.example', u3: 'c@x.example', u4: '' }, teamMap: { t1: 'team-dev', t2: 'team-new' }, parts: { k1: { kind: 'project' as const, status: 'pending' as const }, k2: { kind: 'empty' as const, status: 'pending' as const } } }
    const calls: [string, any][] = []
    api.post.mockImplementation(async (url: string, body: any) => {
      calls.push([url, body])
      if (url === '/manage/transfer/org/part') {
        const marked = !!body.exportId && calls.some(([u]) => u === '/manage/transfer/projects/finish') || body.key === 'k2'
        if (marked) handle.parts[body.key as 'k1'] = { ...handle.parts[body.key as 'k1'], status: 'done' }
        return { marked, parts: handle.parts }
      }
      if (url === '/manage/transfer/projects/context') return { target: { mode: 'new', empty: true, maxFileBytes: 1e9 }, options: { status: [{ key: 'backlog' }], type: [{ key: 'task' }], priority: [{ key: 'medium' }], resolution: [], customField: [] }, duplicates: [], resume: null }
      if (url === '/manage/transfer/projects/begin') return { token: 'job', projectId: 'np', nextSeq: 1, totalSeq: 1, phases: { releaseSteps: 0, chunks: 1, links: 0, docChunks: 0 } }
      if (url === '/manage/transfer/projects/chunk') return { done: true }
      if (url === '/manage/transfer/org/project') return { projectId: 'empty-1' }
      return { done: true }
    })
    await runOrgImport({ archive: a, handle, places: { k1: { name: '웹 (2)', prefix: 'WEB3' }, k2: { name: '빈', prefix: 'EMP' } }, meId: 'me@t.example', confirmDuplicate: false })
    const begin = calls.find(([u]) => u === '/manage/transfer/projects/begin')![1]
    expect(begin.orgImport).toBe('tok')
    expect(begin.target).toEqual({ mode: 'new', name: '웹 (2)', prefix: 'WEB3', teamId: 'team-dev' })
    // u9 is not in the org file's people, so goes by address; it has none there either.
    expect(begin.mapping.users).toEqual({ u1: 'me@t.example', u9: '' })
    expect(calls.find(([u]) => u === '/manage/transfer/org/project')![1]).toMatchObject({ key: 'k2', name: '빈', prefix: 'EMP' })
    expect(calls[calls.length - 1]![0]).toBe('/manage/transfer/org/finish')
  })

  it('does not run a part the server already counts as in', async () => {
    const a = await readItkOrgArchive(orgFile())
    const handle = { token: 'tok', userMap: {}, teamMap: {}, parts: { k1: { kind: 'project' as const, status: 'pending' as const }, k2: { kind: 'empty' as const, status: 'done' as const } } }
    api.post.mockImplementation(async (url: string) => {
      if (url === '/manage/transfer/org/part') { handle.parts.k1 = { ...handle.parts.k1, status: 'done' as any }; return { marked: true, parts: handle.parts } }
      return { done: true }
    })
    await runOrgImport({ archive: a, handle, places: {}, meId: 'me', confirmDuplicate: false })
    expect(api.post.mock.calls.map(([u]) => u)).toEqual(['/manage/transfer/org/part', '/manage/transfer/org/finish'])
  })
})

it('an ItkError is what a non-zip gives', async () => {
  await expect(readItkOrgArchive(new Blob(['not a zip']))).rejects.toBeInstanceOf(ItkError)
})
