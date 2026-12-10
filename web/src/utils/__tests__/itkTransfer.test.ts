import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/api/client', () => api)

import { buildItkArchive, readItkArchive, ItkError, type ItkArchive, type ItkPayload } from '@/utils/itkArchive'
import { itkErrorMessage } from '@/utils/itkErrorMessage'
import { ItkValidationError } from '@/utils/itkValidate'
import {
  buildLocalPreview, commitImport, exportIssueAsItk, fetchImportContext, fetchIssueExport, summarizeArchive,
  type ImportContext, type ImportMapping,
} from '@/utils/itkTransfer'

const FILE = { id: 'f1', path: 'files/f1/a.txt', name: 'a.txt', size: 5, contentType: 'text/plain', role: 'attachment' as const }
const INLINE = { id: 'f2', path: 'files/f2/s.png', name: 's.png', size: 3, contentType: 'image/png', role: 'inline' as const, originalUrl: 'https://x/upload/editor-images/a/s.png' }

function payload(files: any[] = [FILE]): ItkPayload {
  return {
    manifest: { format: 'itk', formatVersion: 1, kind: 'issue', exportId: 'e-1', exportedBy: 'p1', root: 'i1', files },
    people: [
      { ref: 'p1', name: '내보낸사람', email: 'exporter@src.example' },
      { ref: 'p2', name: '김매칭', email: 'Match@Target.example' },
      { ref: 'p3', name: '홍길동', email: 'gone@src.example' },
    ],
    issues: [
      { ref: 'i1', code: 'S-1', title: '비밀 제목', type: 'odd', status: 'backlog', priority: 'high', reporter: 'p3', assignees: ['p2'], customFields: { n: 'abc', gone: 1 }, attachments: [{ file: 'f1' }], comments: [{ ref: 'c1', author: 'p1', content: '비밀 댓글', mentions: [] }], links: [{}] },
      { ref: 'i2', parentRef: 'i1', code: 'S-1-1', title: '하위', status: 'backlog', attachments: [], comments: [], links: [] },
    ],
  }
}

const context: ImportContext = {
  project: { id: 'p', name: 'P', maxFileBytes: 4 },
  options: {
    status: [{ key: 'backlog', label: 'B' }], type: [{ key: 'task', label: 'T' }], priority: [{ key: 'high', label: 'H' }], resolution: [],
    customField: [{ key: 'n', label: 'N', type: 'number', required: false, options: [] }],
  },
  duplicates: [],
}
const members = [{ userId: 'match@target.example', name: '김', email: 'match@target.example' }]
const archive = (): ItkArchive => ({ payload: payload(), files: new Map([['f1', new TextEncoder().encode('hello') as Uint8Array<ArrayBuffer>]]) })
const MAPPING: ImportMapping = { users: {}, status: {}, type: {}, priority: {}, resolution: {}, customField: {}, defaultResolution: '' }

let saved: Blob[]
beforeEach(() => {
  api.get.mockReset(); api.post.mockReset(); vi.unstubAllGlobals(); saved = []
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => { saved.push(b); return 'blob:x' }, revokeObjectURL: () => {} }))
  vi.stubGlobal('document', { createElement: () => ({ click() {}, remove() {}, set href(_v: string) {}, set download(_v: string) {} }), body: { appendChild() {} } })
})

describe('export', () => {
  const data = (files: any[]) => ({ ...payload(files), fileUrls: Object.fromEntries(files.map((f) => [f.id, `https://s3/${f.id}`])), warnings: [{ kind: 'attachment_skipped', name: '남의 파일.pdf' }] })
  const args = { projectId: 'p', issueId: 'i', issueCode: 'S-1', orgSlug: 'acme', include: { attachments: true, subIssues: true, comments: true }, reason: '이관 사유' }

  it('sends the reason and format with the request', async () => {
    api.get.mockResolvedValue(data([]))
    await fetchIssueExport('p', 'i', args.include, { reason: '이관 사유', format: 'pdf' })
    const url = new URL(api.get.mock.calls[0]![0], 'http://x')
    expect(url.searchParams.get('reason')).toBe('이관 사유')
    expect(url.searchParams.get('format')).toBe('pdf')
  })

  it('writes no file when the server refuses', async () => {
    api.get.mockRejectedValue(new Error('no audit'))
    await expect(exportIssueAsItk(args)).rejects.toThrow('no audit')
    expect(saved).toHaveLength(0)
  })

  it('skips a dead inline image and reports it along with the server warnings', async () => {
    api.get.mockResolvedValue(data([FILE, INLINE]))
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (u.endsWith('f2') ? new Response('', { status: 404 }) : new Response('hello'))))
    const warnings = await exportIssueAsItk(args)
    expect(warnings.map((w) => w.name).sort()).toEqual(['s.png', '남의 파일.pdf'].sort())
    expect(saved).toHaveLength(1)
    const read = await readItkArchive(saved[0]!)
    expect(read.payload.manifest.files.map((f) => f.id)).toEqual(['f1'])
  })

  it('aborts when a real attachment cannot be fetched', async () => {
    api.get.mockResolvedValue(data([FILE]))
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 403 })))
    await expect(exportIssueAsItk(args)).rejects.toThrow('a.txt')
    expect(saved).toHaveLength(0)
  })
})

describe('local preview', () => {
  it('summarises a file without any server data', () => {
    const s = summarizeArchive(archive())
    expect(s).toMatchObject({ formatVersion: 1, kind: 'issue', totalBytes: 5, comments: 1 })
    expect(s.issues.map((i) => [i.code, i.isSub, i.comments, i.attachments])).toEqual([['S-1', false, 1, 1], ['S-1-1', true, 0, 0]])
  })

  it('tolerates a malformed file, because an invalid one is shown too', () => {
    const bad = { payload: { manifest: { format: 'itk', formatVersion: 1, kind: 'issue', files: 'x' }, issues: [null], people: [] }, files: new Map() } as unknown as ItkArchive
    expect(summarizeArchive(bad).issues).toHaveLength(1)
  })

  it('suggests the exporter as me and others by e-mail, case-insensitively', () => {
    const p = buildLocalPreview(archive(), context, members, 'me@target.example')
    const by = Object.fromEntries(p.people.map((x) => [x.ref, x]))
    expect(by.p1).toMatchObject({ matchedUserId: 'me@target.example', matchedBy: 'exporter' })
    expect(by.p2).toMatchObject({ matchedUserId: 'match@target.example', matchedBy: 'email' })
    expect(by.p3).toMatchObject({ matchedUserId: '', matchedBy: null })
  })

  it('finds values this server lacks, invalid field values and oversized files', () => {
    const p = buildLocalPreview({ payload: payload(), files: new Map() }, { ...context, project: { ...context.project, maxFileBytes: 1 } }, members, 'me')
    expect(p.unknown.type).toEqual([{ key: 'odd', count: 1 }])
    expect(p.unknown.customField).toEqual([{ key: 'gone', count: 1 }])
    expect(p.invalidCustomFields).toEqual([{ key: 'n', count: 1 }])
    expect(p.skippedFiles.map((f) => f.fileId)).toEqual(['f1'])
  })

  it('asks the server with the project and export id and nothing about the content', async () => {
    api.post.mockResolvedValue(context)
    await fetchImportContext('p', 'e-1')
    const [path, body] = api.post.mock.calls[0]!
    expect(path).toBe('/manage/transfer/issues/context')
    expect(body).toEqual({ projectId: 'p', exportId: 'e-1' })
    expect(JSON.stringify(body)).not.toMatch(/비밀|gone@/)
  })
})

describe('commit', () => {
  function server() {
    api.post.mockImplementation(async (path: string) => {
      if (path.endsWith('/preview')) return { token: 't', skippedFiles: [] }
      if (path.endsWith('/prepare')) return { uploads: [{ fileId: 'f1', url: 'https://s3/put', contentType: 'text/plain' }] }
      return { root: { code: 'T-1' } }
    })
  }
  const put = vi.fn(async () => new Response(''))

  it('runs preview, upload and commit in that order, carrying the personal-data choice', async () => {
    server(); put.mockClear(); vi.stubGlobal('fetch', put)
    await commitImport({ projectId: 'p', archive: archive(), mapping: MAPPING, confirmDuplicate: false, personalData: 'anonymize' })
    expect(api.post.mock.calls.map((c) => c[0].split('/').pop())).toEqual(['preview', 'prepare', 'commit'])
    expect(put).toHaveBeenCalledTimes(1)
    expect((put.mock.calls[0] as any[])[1].headers).toEqual({ 'Content-Type': 'text/plain' })
    expect(api.post.mock.calls[2]![1].personalData).toBe('anonymize')
  })

  it('uploads nothing when the server refuses the file at confirm', async () => {
    api.post.mockRejectedValue(new Error('invalid')); put.mockClear(); vi.stubGlobal('fetch', put)
    await expect(commitImport({ projectId: 'p', archive: archive(), mapping: MAPPING, confirmDuplicate: false, personalData: 'name_only' })).rejects.toThrow('invalid')
    expect(put).not.toHaveBeenCalled()
  })

  it('leaves out what the server skipped', async () => {
    api.post.mockImplementation(async (path: string, body: any) => {
      if (path.endsWith('/preview')) return { token: 't', skippedFiles: [{ fileId: 'f1' }] }
      expect(path.endsWith('/prepare')).toBe(false)
      return { body }
    })
    put.mockClear(); vi.stubGlobal('fetch', put)
    await commitImport({ projectId: 'p', archive: archive(), mapping: MAPPING, confirmDuplicate: false, personalData: 'name_only' })
    expect(put).not.toHaveBeenCalled()
  })

  it('stops if an upload fails', async () => {
    server(); vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })))
    await expect(commitImport({ projectId: 'p', archive: archive(), mapping: MAPPING, confirmDuplicate: false, personalData: 'name_only' })).rejects.toThrow('a.txt')
    expect(api.post.mock.calls.some((c) => c[0].endsWith('/commit'))).toBe(false)
  })
})

describe('itkErrorMessage', () => {
  const t = (k: string, v?: Record<string, unknown>) => `${k}${v ? JSON.stringify(v) : ''}`
  it('translates local errors', () => {
    expect(itkErrorMessage(new ItkError('bad_path'), t)).toBe('views.issueTransfer.error_bad_path')
    expect(itkErrorMessage(new ItkValidationError('ITK_INVALID', 'x'), t)).toContain('validation_ITK_INVALID')
  })
  it('adds what a failed import left behind', () => {
    const e = Object.assign(new Error('실패'), { data: { leftover: ['T-1'], filesRemoved: false } })
    const m = itkErrorMessage(e, t)
    expect(m).toContain('leftoverIssues')
    expect(m).toContain('filesRemain')
  })
  it('does not repeat codes the server message already names', () => {
    const e = Object.assign(new Error('남은 이슈: T-1'), { data: { leftover: ['T-1'], filesRemoved: true } })
    expect(itkErrorMessage(e, t)).toBe('남은 이슈: T-1')
  })
})

describe('archive helpers used by the export', () => {
  it('builds a file the reader accepts', async () => {
    const zip = buildItkArchive(payload(), new Map([['f1', new TextEncoder().encode('hello')]]))
    expect((await readItkArchive(new Blob([zip]))).payload.issues).toHaveLength(2)
  })
})
