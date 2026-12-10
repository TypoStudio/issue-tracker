// IST-89-3: the browser half of moving documents. Pages from the server are ordered and grouped into
// chunks here; import reads the file locally and asks the server only about the target until the
// person confirms.

import { get, post } from '@/api/client'
import { buildItkDocsArchive, ITK_MAX_FILE_BYTES, itkFileName, ItkError, type ItkDocsArchive, type ItkDocsChunk, type ItkFile } from '@/utils/itkArchive'
import { ITK_DOCS_LIMITS, validateDocsChunk, validateDocsHeader } from '@/utils/itkValidate'
import { downloadBlob, type ExportWarning, type ImportMapping, type ImportMember, type ImportPerson, type PersonalDataMode } from '@/utils/itkTransfer'
import { sha256Hex } from '@/utils/sha256'

export interface DocsExportOptions { attachments: boolean; comments: boolean; versions: boolean; reactions: boolean }

interface DocsPage {
  exportId: string
  docs: any[]
  versions: any[]
  comments: any[]
  people: any[]
  files: ItkFile[]
  fileUrls: Record<string, string>
  warnings: ExportWarning[]
  nextCursor: string | null
  first?: { format: string; formatVersion: number; kind: string; exportedAt: string; exportedBy: string; source: any; options: any; space: any }
}

const CONCURRENCY = 4
// Left free in a chunk for the list of its files.
const CHUNK_ROOM_BYTES = 400 * 1024

export async function forEachLimited<T>(items: T[], fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]!)
  }))
}

export type DocsProgress = (stage: 'pages' | 'files' | 'steps', done: number, total: number) => void

const textOfRecord = (r: any): string => String(r.bodyHtml ?? r.body ?? '')

/** Every page of a space's documents. Shared with the project export. */
export async function collectDocs(args: { spaceId: string; rootDocId?: string; include: DocsExportOptions; reason: string; onProgress?: DocsProgress }) {
  const flag = (v: boolean) => (v ? '1' : '0')
  const { include } = args
  let head: DocsPage['first']
  let exportId = ''
  let cursor: string | null = null
  const docs: any[] = []
  const versions: any[] = []
  const comments: any[] = []
  const people = new Map<string, any>()
  const files = new Map<string, ItkFile>()
  const urls = new Map<string, string>()
  const fileCounts = new WeakMap<object, number>()
  const warnings: ExportWarning[] = []
  do {
    const qs: URLSearchParams = new URLSearchParams(cursor ? { spaceId: args.spaceId, cursor } : {
      spaceId: args.spaceId, attachments: flag(include.attachments), comments: flag(include.comments), versions: flag(include.versions), reactions: flag(include.reactions), reason: args.reason,
      ...(args.rootDocId ? { rootDocId: args.rootDocId } : {}),
    })
    const page: DocsPage = await get<DocsPage>(`/manage/transfer/docs/export?${qs}`)
    if (page.first) { head = page.first; exportId = page.exportId }
    const inline = page.files.filter((f) => f.role === 'inline')
    for (const r of [...page.docs, ...page.versions, ...page.comments]) {
      fileCounts.set(r, (r.attachments?.length || 0) + inline.filter((f) => textOfRecord(r).includes(f.originalUrl || '\0')).length)
    }
    docs.push(...page.docs)
    versions.push(...page.versions)
    comments.push(...page.comments)
    for (const p of page.people) people.set(p.ref, p)
    for (const f of page.files) { files.set(f.id, f); urls.set(f.id, page.fileUrls[f.id]!) }
    warnings.push(...page.warnings)
    args.onProgress?.('pages', docs.length, 0)
    cursor = page.nextCursor
  } while (cursor)
  return { head, exportId, docs, versions, comments, people, files, urls, warnings, fileCounts }
}

/**
 * Pages arrive in storage order. A file needs each parent before its children, siblings in their
 * order, and each chunk within what one import step accepts. A parent the exporter could not see, or
 * outside the chosen tree, is not in the file: that page becomes a top-level one.
 */
export function arrangeDocs(docs: any[], versions: any[], comments: any[], fileCounts: WeakMap<object, number>): ItkDocsChunk[] {
  const D = ITK_DOCS_LIMITS
  const byRef = new Map(docs.map((d) => [d.ref, d]))
  const kids = new Map<string, any[]>()
  const roots: any[] = []
  for (const d of docs) {
    if (d.parentRef && byRef.has(d.parentRef)) {
      kids.set(d.parentRef, [...(kids.get(d.parentRef) || []), d])
    } else {
      d.parentRef = null
      roots.push(d)
    }
  }
  const bySibling = (a: any, b: any) => (a.order ?? 0) - (b.order ?? 0) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.ref).localeCompare(String(b.ref))
  const ordered: any[] = []
  const visit = (d: any, depth: number) => {
    if (depth > D.TREE_DEPTH) d.parentRef = null
    ordered.push(d)
    for (const k of (kids.get(d.ref) || []).sort(bySibling)) visit(k, depth >= D.TREE_DEPTH ? 1 : depth + 1)
  }
  roots.sort(bySibling).forEach((r) => visit(r, 1))

  const groupBy = (list: any[]) => {
    const out = new Map<string, any[]>()
    for (const r of list) out.set(r.doc, [...(out.get(r.doc) || []), r])
    return out
  }
  const versionsOf = groupBy(versions)
  const commentsOf = groupBy(comments)
  const encoder = new TextEncoder()
  const chunks: ItkDocsChunk[] = []
  let bytes = 0
  let files = 0
  let records = 0
  const open = () => { chunks.push({ docs: [], versions: [], comments: [] }); bytes = 0; files = 0; records = 0 }
  const add = (kind: keyof ItkDocsChunk, record: any) => {
    const size = encoder.encode(JSON.stringify(record)).length
    const owned = fileCounts.get(record) || 0
    const current = chunks[chunks.length - 1]
    if (!current || records >= D.CHUNK_RECORDS || bytes + size > D.CHUNK_BYTES - CHUNK_ROOM_BYTES || files + owned > D.CHUNK_FILES || (kind === 'docs' && current.docs.length >= D.CHUNK_DOCS)) open()
    chunks[chunks.length - 1]![kind].push(record)
    bytes += size
    files += owned
    records++
  }
  for (const d of ordered) {
    add('docs', d)
    for (const v of (versionsOf.get(d.ref) || [])) add('versions', v)
    for (const c of (commentsOf.get(d.ref) || [])) add('comments', c)
  }
  return chunks
}

export async function fetchFiles(list: ItkFile[], urls: Map<string, string>, warnings: ExportWarning[], onProgress?: DocsProgress) {
  const bodies = new Map<string, Uint8Array>()
  const dead = new Set<string>()
  let done = 0
  let total = 0
  await forEachLimited(list, async (f) => {
    let bytes: Uint8Array | null = null
    try {
      const res = await fetch(urls.get(f.id)!)
      if (res.ok) bytes = new Uint8Array(await res.arrayBuffer())
    } catch { bytes = null }
    if (!bytes) {
      if (f.role !== 'inline') throw new Error(f.name)
      dead.add(f.id)
      warnings.push({ kind: 'inline_image_skipped', name: f.name })
    } else {
      total += bytes.length
      if (total > ITK_MAX_FILE_BYTES) throw new ItkError('too_large')
      f.size = bytes.length
      bodies.set(f.id, bytes)
    }
    done++
    onProgress?.('files', done, list.length)
  })
  return { bodies, dead }
}

export async function exportDocsAsItk(args: { spaceId: string; rootDocId?: string; orgSlug: string; include: DocsExportOptions; reason: string; onProgress?: DocsProgress }): Promise<ExportWarning[]> {
  const { bytes, warnings } = await buildDocsItk(args)
  downloadBlob(new Blob([bytes], { type: 'application/zip' }), itkFileName(args.orgSlug, 'docs'))
  return warnings
}

/** The document file, without saving it: an org file holds the org's and each empty project's. */
export async function buildDocsItk(args: { spaceId: string; rootDocId?: string; include: DocsExportOptions; reason: string; onProgress?: DocsProgress }): Promise<{ bytes: Uint8Array<ArrayBuffer>; warnings: ExportWarning[] }> {
  const c = await collectDocs(args)
  if (!c.head) throw new ItkError('not_itk')
  const D = ITK_DOCS_LIMITS
  const chunks = arrangeDocs(c.docs, c.versions, c.comments, c.fileCounts)
  if (c.people.size > D.PEOPLE || c.files.size > D.FILES || chunks.length > D.CHUNKS || c.versions.length > D.VERSIONS_TOTAL || c.comments.length > D.COMMENTS_TOTAL) throw new ItkError('too_large')
  const list = [...c.files.values()]
  const { bodies, dead } = await fetchFiles(list, c.urls, c.warnings, args.onProgress)
  const { space, ...manifestHead } = c.head
  const manifest = { ...manifestHead, format: 'itk', exportId: c.exportId, chunks: chunks.length, sections: { space: 'data/space.json', people: 'data/people.json', docs: 'data/docs-NNNN.json' }, files: list.filter((f) => !dead.has(f.id)) } as any
  return { bytes: buildItkDocsArchive({ manifest, space, people: [...c.people.values()], chunks }, bodies), warnings: c.warnings }
}

// ── Import: reading the file ──

type FilesSource = { payload: { manifest: { files: ItkFile[] } }; files: Map<string, Uint8Array<ArrayBuffer>> }

const hashOf = (value: unknown) => sha256Hex(new TextEncoder().encode(JSON.stringify(value)))

function filesOfChunk(archive: FilesSource, chunk: ItkDocsChunk): ItkFile[] {
  const owned = new Set<string>()
  for (const r of [...chunk.docs, ...chunk.comments]) for (const a of r.attachments || []) owned.add(a.file)
  const text = [...chunk.docs, ...chunk.versions, ...chunk.comments].map(textOfRecord).join('\n')
  return archive.payload.manifest.files
    .filter((f) => (f.role === 'inline' ? text.includes(f.originalUrl || '\0') : owned.has(f.id)))
    .map((f) => ({ ...f, size: archive.files.get(f.id)?.length ?? f.size }))
}

/** One chunk exactly as it is sent, and hashed. */
export function docChunkBody(archive: FilesSource, chunk: ItkDocsChunk) {
  return { docs: chunk.docs, versions: chunk.versions, comments: chunk.comments, files: filesOfChunk(archive, chunk) }
}

export function docHashes(archive: FilesSource, chunks: ItkDocsChunk[]): string[] {
  return chunks.map((c) => {
    const body = docChunkBody(archive, c)
    return hashOf({ docs: body.docs, versions: body.versions, comments: body.comments, files: body.files })
  })
}

export function docIndexOf(chunks: ItkDocsChunk[]) {
  return chunks.flatMap((c, n) => c.docs.map((d) => ({ ref: d.ref, parentRef: d.parentRef || null, code: d.code || '', seq: n + 1, visibility: d.visibility })))
}

const hashCache = new WeakMap<object, string[]>()
function headerOf(archive: ItkDocsArchive) {
  const { manifest, space, people, chunks } = archive.payload
  const { files: _files, ...head } = manifest
  let chunkHashes = hashCache.get(archive)
  if (!chunkHashes) { chunkHashes = docHashes(archive, chunks); hashCache.set(archive, chunkHashes) }
  return { manifest: head, space, people, index: docIndexOf(chunks), chunkHashes }
}

/** Throws ItkValidationError on the first problem, the way the server would. */
export function validateDocsArchive(archive: ItkDocsArchive): void {
  const { manifest, chunks } = archive.payload
  const ctx = validateDocsHeader(headerOf(archive))
  const D = ITK_DOCS_LIMITS
  if (manifest.files.length > D.FILES) throw new ItkError('too_large')
  chunks.forEach((c, n) => validateDocsChunk({ ...c, files: filesOfChunk(archive, c) }, n + 1, ctx))
  const total = (key: 'versions' | 'comments') => chunks.reduce((sum, c) => sum + c[key].length, 0)
  if (total('versions') > D.VERSIONS_TOTAL || total('comments') > D.COMMENTS_TOTAL) throw new ItkError('too_large')
}

export interface DocsFileSummary {
  formatVersion: unknown
  kind: unknown
  orgName: string
  exportedAt: string | null
  spaceName: string
  totalBytes: number
  docs: number
  versions: number
  comments: number
  files: number
  visibility: { org: number; team: number; private: number }
}

export function summarizeDocs(chunks: ItkDocsChunk[]) {
  const docs = chunks.flatMap((c) => c.docs)
  const count = (v: string) => docs.filter((d) => d.visibility === v).length
  return { docs: docs.length, versions: chunks.reduce((n, c) => n + c.versions.length, 0), comments: chunks.reduce((n, c) => n + c.comments.length, 0), visibility: { org: count('org'), team: count('team'), private: count('private') } }
}

export function summarizeDocsArchive(archive: ItkDocsArchive): DocsFileSummary {
  const { manifest, space, chunks } = archive.payload
  let totalBytes = 0
  for (const b of archive.files.values()) totalBytes += b.length
  return {
    formatVersion: manifest.formatVersion, kind: manifest.kind, orgName: manifest.source?.orgName || manifest.source?.orgSlug || '',
    exportedAt: manifest.exportedAt || null, spaceName: String(space?.name ?? ''), totalBytes, files: manifest.files.length, ...summarizeDocs(chunks),
  }
}

// ── Import: what the server says about the target ──

export interface DocsImportContext {
  target: { spaceId: string; kind: 'org' | 'project'; name: string; isPublic: boolean; confidential: boolean; maxFileBytes: number; widens: boolean }
  duplicates: { visible: boolean; projectName?: string }[]
  resume: { nextSeq: number; totalSeq: number; projectId: string } | null
}

/** Sends the target and the export id, and what kind of space the file came from. Nothing else. */
export function fetchDocsContext(spaceId: string, archive: ItkDocsArchive): Promise<DocsImportContext> {
  const { manifest, space } = archive.payload
  return post<DocsImportContext>('/manage/transfer/docs/context', { spaceId, exportId: manifest.exportId, sourceSpaceKind: space?.kind, sourceConfidential: space?.confidential === true })
}

/** Who appears in a set of document chunks, for the people-mapping list. */
export function docPeople(people: any[], chunks: ItkDocsChunk[], exportedBy: unknown, members: ImportMember[], meId: string): ImportPerson[] {
  const roles = new Map<string, Set<string>>(people.map((p) => [p.ref, new Set()]))
  const mark = (ref: string | null | undefined, role: string) => { if (ref) roles.get(ref)?.add(role) }
  for (const c of chunks) {
    for (const d of c.docs) { mark(d.createdBy, 'author'); mark(d.updatedBy, 'author'); for (const r of d.reactions || []) mark(r.person, 'reaction') }
    for (const v of c.versions) mark(v.updatedBy, 'author')
    for (const x of c.comments) mark(x.author, 'commenter')
  }
  return people.filter((p) => roles.get(p.ref)?.size).map((p) => {
    const email = String(p.email || '').toLowerCase()
    const hit = email ? members.find((m) => m.email.toLowerCase() === email) : undefined
    const isExporter = p.ref === exportedBy && !!meId
    return { ref: p.ref, name: p.name || '', email: p.email || '', matchedUserId: isExporter ? meId : hit?.userId || '', matchedBy: isExporter ? 'exporter' : hit ? 'email' : null, roles: [...roles.get(p.ref)!] } as ImportPerson
  })
}

export type DocVisibilityChoice = { org: { mode: 'org' | 'team' | 'private'; teamIds?: string[] }; team?: { mode: 'team' | 'private'; teamIds?: string[] } }

export interface JobHandle {
  token: string
  projectId: string
  nextSeq: number
  totalSeq: number
  phases: { releaseSteps: number; chunks: number; links: number; docChunks?: number }
}

export function beginDocsImport(args: { archive: ItkDocsArchive; spaceId: string; mapping: Pick<ImportMapping, 'users'>; confirmDuplicate: boolean; personalData: PersonalDataMode; visibility: DocVisibilityChoice; confirmWiden: boolean; orgImport?: string }): Promise<JobHandle> {
  return post<JobHandle>('/manage/transfer/docs/begin', { spaceId: args.spaceId, payload: headerOf(args.archive), mapping: args.mapping, confirmDuplicate: args.confirmDuplicate, personalData: args.personalData, visibility: args.visibility, confirmWiden: args.confirmWiden, ...(args.orgImport ? { orgImport: args.orgImport } : {}) })
}

/** Prepares and uploads a chunk's files. A file's owner decides its folder, so it travels with the request. */
export async function uploadDocFiles(token: string, n: number, chunk: ItkDocsChunk, files: ItkFile[], archive: FilesSource): Promise<void> {
  if (!files.length) return
  const owner = new Map<string, { doc: string; comment?: string }>()
  for (const d of chunk.docs) for (const a of d.attachments || []) owner.set(a.file, { doc: d.ref })
  for (const c of chunk.comments) for (const a of c.attachments || []) owner.set(a.file, { doc: c.doc, comment: c.ref })
  const { uploads } = await post<{ uploads: { fileId: string; url: string; contentType: string }[] }>('/manage/transfer/projects/prepare', {
    token, chunk: n, files: files.map(({ id, name, size, contentType, role }) => ({ id, name, size, contentType, role, ...owner.get(id) })),
  })
  await forEachLimited(uploads, async (u) => {
    const res = await fetch(u.url, { method: 'PUT', headers: { 'Content-Type': u.contentType }, body: new Blob([archive.files.get(u.fileId)!], { type: u.contentType }) })
    if (!res.ok) throw new Error(u.fileId)
  })
}
